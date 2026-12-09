import { describe, expect, it } from "vitest";
import { applyModelOverrides, buildCatalogModels, imageInputOverride, isDesktopConfiguredProvider, isModelEnabled, isProviderEnabled, pickFallbackModel, pickNewSessionModel, pruneDisabledModelRefs, resolveRestoredSessionModel } from "./model-catalog.js";
import type { ProviderSettings } from "../shared/protocol.js";

describe("desktop model catalog visibility", () => {
  it("hides providers configured only by inherited environment variables", () => {
    expect(isDesktopConfiguredProvider({ configured: true, source: "environment" })).toBe(false);
  });

  it("keeps explicit runtime, stored, and provider configuration visible", () => {
    expect(isDesktopConfiguredProvider({ configured: true, source: "runtime" })).toBe(true);
    expect(isDesktopConfiguredProvider({ configured: true, source: "stored" })).toBe(true);
    expect(isDesktopConfiguredProvider({ configured: true, source: "models_json_key" })).toBe(true);
  });

  it("hides providers without usable authentication", () => {
    expect(isDesktopConfiguredProvider(undefined)).toBe(false);
    expect(isDesktopConfiguredProvider({ configured: false })).toBe(false);
  });
});

const catalog = [
  { provider: "openrouter", id: "openai/gpt-4o", name: "GPT-4o", input: ["text", "image"] as ("text" | "image")[] },
  { provider: "openrouter", id: "openai/gpt-4o-mini", name: "GPT-4o mini", input: ["text"] as ("text" | "image")[] },
  { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", input: ["text"] as ("text" | "image")[] }
];

describe("buildCatalogModels", () => {
  it("keeps disabled models in the catalog and annotates them instead of filtering", () => {
    const providers: ProviderSettings[] = [{
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "",
      custom: false,
      models: [
        { id: "openai/gpt-4o", name: "GPT-4o", enabled: true },
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", enabled: false }
      ]
    }];
    const options = buildCatalogModels(catalog, providers, new Set(["openrouter"]));

    // 回归：旧实现直接 filter 掉禁用模型，设置页重进后只剩启用的模型，
    // 搜索框（length > 8 才出现）消失、其余模型不可见。
    expect(options).toHaveLength(3);
    expect(options.map((model) => model.enabled)).toEqual([true, false, undefined]);
    expect(options[2]!.enabled).toBeUndefined();
  });

  it("treats providers and models missing from settings as enabled", () => {
    const options = buildCatalogModels(catalog, undefined, new Set());
    expect(options.every((model) => model.enabled === undefined)).toBe(true);
  });

  it("derives configured/imageInput from inputs and passes through catalog fields", () => {
    const options = buildCatalogModels(catalog, [], new Set(["anthropic"]));
    expect(options[0]).toMatchObject({ provider: "openrouter", id: "openai/gpt-4o", name: "GPT-4o", configured: false, imageInput: true });
    expect(options[1]).toMatchObject({ imageInput: false });
    expect(options[2]).toMatchObject({ configured: true });
  });

  it("lets stored settings override the catalog's image input flag in both directions", () => {
    // 回归：内置服务商手动拉取的新模型只有 id/name、输入类型克隆模板，用户
    // 需要在设置里手动标记「图片输入」；目录推送必须尊重这个覆盖值，否则
    // 顶栏/附件逻辑仍按旧元数据判定。覆盖是双向的（false 也能封住误报的多模态）。
    const providers: ProviderSettings[] = [{
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "",
      custom: false,
      models: [
        { id: "openai/gpt-4o", name: "GPT-4o", imageInput: false },
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", imageInput: true }
      ]
    }];
    const options = buildCatalogModels(catalog, providers, new Set());
    expect(options[0]).toMatchObject({ id: "openai/gpt-4o", imageInput: false });
    expect(options[1]).toMatchObject({ id: "openai/gpt-4o-mini", imageInput: true });
    // 未标注的模型回退到目录元数据。
    expect(options[2]).toMatchObject({ id: "claude-sonnet-4", imageInput: false });
  });
});

describe("imageInputOverride", () => {
  it("looks up the per-model mark from settings providers", () => {
    const providers: ProviderSettings[] = [{
      id: "zai-coding-cn",
      name: "z.ai coding cn",
      baseUrl: "",
      custom: false,
      models: [{ id: "glm-4.6", name: "GLM-4.6", imageInput: true }]
    }];
    expect(imageInputOverride({ provider: "zai-coding-cn", id: "glm-4.6" }, providers)).toBe(true);
    expect(imageInputOverride({ provider: "zai-coding-cn", id: "glm-4.6" }, undefined)).toBeUndefined();
    expect(imageInputOverride({ provider: "other", id: "glm-4.6" }, providers)).toBeUndefined();
    expect(imageInputOverride({ provider: "zai-coding-cn", id: "missing" }, providers)).toBeUndefined();
    expect(imageInputOverride({}, providers)).toBeUndefined();
  });

  it("pushes effective token limits (user override first, catalog value otherwise)", () => {
    // 目录原值直接下发；用户手动修正后以修正值为准（设置页编辑框回显的口径）。
    const withLimits = [
      ...catalog,
      { provider: "openrouter", id: "x/limited", name: "Limited", input: ["text"] as ("text" | "image")[], contextWindow: 65536, maxTokens: 8192 }
    ];
    const providers: ProviderSettings[] = [{
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "",
      custom: false,
      models: [{ id: "openai/gpt-4o", name: "GPT-4o", contextWindow: 400000 }]
    }];
    const options = buildCatalogModels(withLimits, providers, new Set());
    expect(options[0]).toMatchObject({ id: "openai/gpt-4o", contextWindow: 400000 });
    expect(options[0]!.maxTokens).toBeUndefined();
    expect(options.find((model) => model.id === "x/limited")).toMatchObject({ contextWindow: 65536, maxTokens: 8192 });
    // 无限额信息的条目不携带这两个字段。
    const bare = options.find((model) => model.id === "claude-sonnet-4");
    expect(bare).not.toHaveProperty("contextWindow");
  });
});

describe("isModelEnabled", () => {
  const providers: ProviderSettings[] = [{
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "",
    custom: false,
    enabled: true,
    models: [
      { id: "openai/gpt-4o", name: "GPT-4o", enabled: true },
      { id: "openai/gpt-4o-mini", name: "GPT-4o mini", enabled: false }
    ]
  }];

  it("treats explicit enabled:false as disabled and everything else as enabled", () => {
    expect(isModelEnabled("openrouter", "openai/gpt-4o", providers)).toBe(true);
    expect(isModelEnabled("openrouter", "openai/gpt-4o-mini", providers)).toBe(false);
  });

  it("defaults providers and models missing from settings to enabled", () => {
    // 自定义服务商（无 custom:false）恒启用，缺条目也启用。
    const custom: ProviderSettings[] = [{ id: "anthropic", name: "Anthropic", baseUrl: "https://a.test/v1", models: [] }];
    expect(isModelEnabled("anthropic", "claude-sonnet-4", custom)).toBe(true);
    expect(isModelEnabled("openrouter", "not-listed", providers)).toBe(true);
    // 设置尚未下发（undefined）时按旧口径放行，不把「未知」误判为「停用」。
    expect(isModelEnabled("openrouter", "openai/gpt-4o", undefined)).toBe(true);
  });

  // —— 2026-12-09：内置服务启用开关（缺省关）——
  it("built-in services default to disabled until explicitly enabled", () => {
    const withoutSwitch: ProviderSettings[] = [{ id: "openai", name: "OpenAI", baseUrl: "", custom: false, models: [{ id: "gpt-4o", name: "GPT-4o", enabled: true }] }];
    // 没勾服务开关：即使模型勾选了也不可选。
    expect(isModelEnabled("openai", "gpt-4o", withoutSwitch)).toBe(false);
    // settings.providers 里根本没这条：内置服务同样视为停用。
    expect(isModelEnabled("openai", "gpt-4o", [])).toBe(false);
    // 显式启用后恢复。
    expect(isModelEnabled("openai", "gpt-4o", [{ ...withoutSwitch[0]!, enabled: true }])).toBe(true);
  });

  it("keeps custom providers enabled regardless of the switch field", () => {
    const custom: ProviderSettings[] = [{ id: "proxy", name: "代理", baseUrl: "https://p.test/v1", models: [{ id: "m", name: "M" }] }];
    expect(isProviderEnabled("proxy", custom)).toBe(true);
    expect(isModelEnabled("proxy", "m", custom)).toBe(true);
  });

  // —— 2026-12-09 用户拍板：升级后一律默认关闭（不因已存密钥/已勾模型而自动启用）——
  // 判定只看 `enabled === true`，与 keyConfigured / 模型勾选无关；目录与回退都不泄漏。
  it("never treats a keyed or fully-checked built-in service as enabled", () => {
    const legacy: ProviderSettings[] = [{
      id: "openai",
      name: "OpenAI",
      baseUrl: "",
      custom: false,
      keyConfigured: true,
      models: [{ id: "gpt-4o", name: "GPT-4o", enabled: true }]
    }];
    expect(isProviderEnabled("openai", legacy)).toBe(false);
    expect(isModelEnabled("openai", "gpt-4o", legacy)).toBe(false);
    // 目录仍逐条下发（设置页要还原勾选与开关），但每条都盖上停用标记。
    const cataloged = buildCatalogModels([{ provider: "openai", id: "gpt-4o", name: "GPT-4o", input: ["text"] }], legacy, new Set(["openai"]));
    expect(cataloged[0]).toMatchObject({ enabled: true, providerEnabled: false });
    // 回退也不能落进这个「已配密钥但未启用」的服务。
    expect(pickFallbackModel([{ provider: "openai", id: "gpt-4o" }], legacy, () => true)).toBeUndefined();
  });
});

describe("isProviderEnabled", () => {
  it("reads the built-in switch and defaults it to off", () => {
    expect(isProviderEnabled("openai", [{ id: "openai", name: "OpenAI", baseUrl: "", custom: false, models: [] }])).toBe(false);
    expect(isProviderEnabled("openai", [{ id: "openai", name: "OpenAI", baseUrl: "", custom: false, enabled: true, models: [] }])).toBe(true);
    expect(isProviderEnabled("openai", [])).toBe(false);
    // 设置未下发：按旧口径放行。
    expect(isProviderEnabled("openai", undefined)).toBe(true);
  });
});

describe("pickFallbackModel", () => {
  const providers: ProviderSettings[] = [{
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "",
    custom: false,
    enabled: true,
    models: [{ id: "openai/gpt-4o-mini", name: "GPT-4o mini", enabled: false }]
  }];
  const candidates = [
    { provider: "openrouter", id: "openai/gpt-4o", name: "GPT-4o" },
    { provider: "openrouter", id: "openai/gpt-4o-mini", name: "GPT-4o mini" },
    { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }
  ];

  it("picks the first enabled model of a configured provider", () => {
    expect(pickFallbackModel(candidates, providers, (providerId) => providerId === "openrouter")?.id).toBe("openai/gpt-4o");
  });

  it("skips disabled models even when their provider is configured (2026-09 regression)", () => {
    // 用户取消了某模型勾选，回退绝不能又把它选回去。
    expect(pickFallbackModel(candidates, providers, () => true)?.id).toBe("openai/gpt-4o");
    // 排除 openrouter 后只剩 anthropic：它在 settings 里没有条目 = 内置服务缺省停用，
    // 回退也不能落进去（自定义服务的回退见下一条）。
    expect(pickFallbackModel(candidates, providers, () => true, "openrouter")).toBeUndefined();
  });

  it("never falls back into a disabled built-in service", () => {
    // 服务停用（缺省即停用）：回退只能选自定义服务里的模型。
    const mixed: ProviderSettings[] = [
      { id: "openrouter", name: "OpenRouter", baseUrl: "", custom: false, models: [] },
      { id: "anthropic", name: "Anthropic", baseUrl: "https://a.test/v1", models: [] }
    ];
    expect(pickFallbackModel(candidates, mixed, () => true)?.id).toBe("claude-sonnet-4");
    expect(pickFallbackModel(candidates, mixed, () => true, "anthropic")).toBeUndefined();
  });

  it("requires the provider to be configured", () => {
    expect(pickFallbackModel(candidates, providers, () => false)).toBeUndefined();
  });
});

describe("buildCatalogModels thinking capability", () => {
  it("prefers the user-declared map over the catalog one and passes reasoning through", () => {
    const providers: ProviderSettings[] = [{
      id: "proxy",
      name: "代理",
      baseUrl: "https://proxy.test/v1",
      models: [{ id: "qwen3.8-27b", name: "qwen3.8-27b", thinkingLevelMap: { high: "xhigh", xhigh: "xhigh" } }]
    }];
    const [option] = buildCatalogModels(
      [{ provider: "proxy", id: "qwen3.8-27b", name: "qwen3.8-27b", input: ["text"], reasoning: true, thinkingLevelMap: { low: "low" } }],
      providers,
      new Set(["proxy"])
    );
    expect(option?.thinkingLevelMap).toEqual({ high: "xhigh", xhigh: "xhigh" });
    expect(option?.reasoning).toBe(true);
  });

  it("falls back to the catalog declaration when the user declared nothing", () => {
    const [option] = buildCatalogModels(
      [{ provider: "qwen-token-plan-cn", id: "qwen3.8-flash", name: "Qwen3.8 Flash", input: ["text"], reasoning: true, thinkingLevelMap: { high: null, xhigh: "xhigh" } }],
      [],
      new Set(["qwen-token-plan-cn"])
    );
    expect(option?.thinkingLevelMap).toEqual({ high: null, xhigh: "xhigh" });
  });
});

describe("pruneDisabledModelRefs", () => {
  const providers: ProviderSettings[] = [{
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "",
    custom: false,
    models: [
      { id: "openai/gpt-4o", name: "GPT-4o", enabled: true },
      { id: "openai/gpt-4o-mini", name: "GPT-4o mini", enabled: false }
    ]
  }];
  const base = {
    model: { provider: "openrouter", id: "openai/gpt-4o-mini" },
    agents: [
      { id: "a", defaultModel: { provider: "openrouter", id: "openai/gpt-4o-mini" } },
      { id: "b", defaultModel: { provider: "anthropic", id: "claude-sonnet-4" } },
      { id: "c" }
    ],
    vision: undefined as { provider: string; model: string; enabled?: boolean } | undefined
  };

  it("clears every reference to a disabled model of the provider", () => {
    const pruned = pruneDisabledModelRefs(base, "openrouter", providers[0]!.models);
    expect(pruned.model).toBeUndefined();
    expect(pruned.agents[0]!.defaultModel).toBeUndefined();
    // 其他服务商的引用与无默认模型的助手原样保留（引用相等）。
    expect(pruned.agents[1]!.defaultModel).toBe(base.agents[1]!.defaultModel);
    expect(pruned.agents[2]).toBe(base.agents[2]);
  });

  it("disables vision when it points at a removed model, keeps it otherwise", () => {
    const withVision = { ...base, vision: { provider: "openrouter", model: "openai/gpt-4o-mini", enabled: true } };
    expect(pruneDisabledModelRefs(withVision, "openrouter", providers[0]!.models).vision).toMatchObject({ provider: "openrouter", model: "openai/gpt-4o-mini", enabled: false });
    const untouched = { ...base, vision: { provider: "anthropic", model: "claude-sonnet-4", enabled: true } };
    expect(pruneDisabledModelRefs(untouched, "openrouter", providers[0]!.models).vision).toBe(untouched.vision);
  });

  it("is a no-op when every referenced model stays enabled", () => {
    const keep = {
      ...base,
      model: { provider: "openrouter", id: "openai/gpt-4o" },
      agents: [{ id: "a", defaultModel: { provider: "openrouter", id: "openai/gpt-4o" } }, { id: "c" }]
    };
    const pruned = pruneDisabledModelRefs(keep, "openrouter", providers[0]!.models);
    expect(pruned.model).toBe(keep.model);
    expect(pruned.agents).toBe(keep.agents);
  });
});

describe("applyModelOverrides", () => {
  const target = (input: ("text" | "image")[]) => ({ provider: "zai-coding-cn", id: "glm-5.3-flash", input });

  it("marks image input onto Model.input when the user forces it on", () => {
    // 回归：Pi 的各 API 适配器每次请求按 model.input 把图片降级成
    // "(image omitted: model does not support images)" 占位文本——应用侧的
    // hasImageInput 放行了，图片在 Pi 内部还是会被丢掉，勾选等于没生效。
    const result = applyModelOverrides(target(["text"]), [{ id: "zai-coding-cn", name: "z.ai", baseUrl: "", custom: false, models: [{ id: "glm-5.3-flash", name: "GLM", imageInput: true }] }]);
    expect(result.input).toEqual(["text", "image"]);
  });

  it("removes image input when the user explicitly unchecks it", () => {
    const result = applyModelOverrides(target(["text", "image"]), [{ id: "zai-coding-cn", name: "z.ai", baseUrl: "", custom: false, models: [{ id: "glm-5.3-flash", name: "GLM", imageInput: false }] }]);
    expect(result.input).toEqual(["text"]);
  });

  it("returns the same object when the mark matches the catalog or is absent", () => {
    const text = target(["text"]);
    expect(applyModelOverrides(text, [{ id: "zai-coding-cn", name: "z.ai", baseUrl: "", custom: false, models: [{ id: "glm-5.3-flash", name: "GLM", imageInput: false }] }])).toBe(text);
    expect(applyModelOverrides(text, [{ id: "zai-coding-cn", name: "z.ai", baseUrl: "", custom: false, models: [{ id: "glm-5.3-flash", name: "GLM" }] }])).toBe(text);
    expect(applyModelOverrides(text, [])).toBe(text);
  });

  it("clones once and combines token limits with the input patch", () => {
    const result = applyModelOverrides({ ...target(["text"]), contextWindow: 128000, maxTokens: 16384 }, [{ id: "zai-coding-cn", name: "z.ai", baseUrl: "", custom: false, models: [{ id: "glm-5.3-flash", name: "GLM", imageInput: true, contextWindow: 200000 }] }]);
    expect(result).toEqual({ provider: "zai-coding-cn", id: "glm-5.3-flash", input: ["text", "image"], contextWindow: 200000, maxTokens: 16384 });
  });

  // 2026-09-16：用户声明的思考等级映射必须落到 Model 本身——Pi 的
  // clampThinkingLevel 与各 API 适配器都直接读 model.thinkingLevelMap，
  // 只改应用侧菜单挡不住「选很高被静默降级回 high」。
  it("lands the declared thinking levels on the model (merged over the catalog map)", () => {
    const entry = [{ id: "p", name: "P", baseUrl: "", models: [{ id: "m", name: "M", thinkingLevelMap: { high: "xhigh" } }] }];
    // 内置渠道：目录模型自带生成映射，用户声明叠加在其上（同键取用户值）。
    const applied = applyModelOverrides({ ...target(["text"]), thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: null, xhigh: null, max: null } }, entry);
    // 用户声明优先级更高，同键取用户值（声明的 high: null 覆盖目录的 high: "xhigh"）。
    expect(applied.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: null, xhigh: null, max: null });
    // 目录模型自带的生成映射是叠加基线：用户没声明到的档位保持目录值。
    const mapped = applyModelOverrides({ ...target(["text"]), thinkingLevelMap: { high: "xhigh" } }, entry);
    expect(mapped.thinkingLevelMap).toEqual({ high: "xhigh" });
    // 声明与模型当前映射完全一致时不克隆（保持对象引用，避免每轮重建模型对象）。
    const same = { ...target(["text"]), thinkingLevelMap: { high: "xhigh" } };
    expect(applyModelOverrides(same, entry)).toBe(same);
  });
});

describe("resolveRestoredSessionModel", () => {
  // 回归（2026-08-30）：恢复会话原先交给 Pi 的缺省恢复分支，它从注册表裸取
  // 模型绕过 applyModelOverrides——「拉取模型」注入的新模型只带模板克隆的限额
  // （glm-5.3-flash 落了模板 glm-4.5 的 204800），重启后 settings 修正丢失，
  // 上下文占用显示与自动压缩阈值同时失准。
  const registryModel = { provider: "zai-coding-cn", id: "glm-5.3-flash", name: "GLM", input: ["text"] as ("text" | "image")[], contextWindow: 204800, maxTokens: 131072 };
  const providers: ProviderSettings[] = [{
    id: "zai-coding-cn",
    name: "z.ai",
    baseUrl: "",
    custom: false,
    models: [{ id: "glm-5.3-flash", name: "GLM", imageInput: true, contextWindow: 1000000, maxTokens: 128000 }]
  }];

  it("applies the settings overrides onto the restored registry model", () => {
    const result = resolveRestoredSessionModel(registryModel, true, providers);
    expect(result).toEqual({ provider: "zai-coding-cn", id: "glm-5.3-flash", name: "GLM", input: ["text", "image"], contextWindow: 1000000, maxTokens: 128000 });
    expect(result).not.toBe(registryModel);
    expect(registryModel.contextWindow).toBe(204800);
  });

  it("returns the registry model untouched when no override is stored", () => {
    const plain = { provider: "zai-coding-cn", id: "glm-5.3-flash", input: ["text"] as ("text" | "image")[] };
    expect(resolveRestoredSessionModel(plain, true, undefined)).toBe(plain);
  });

  it("keeps Pi's fallback by returning undefined when the model is missing or unauthenticated", () => {
    expect(resolveRestoredSessionModel(undefined, true, providers)).toBeUndefined();
    expect(resolveRestoredSessionModel(registryModel, false, providers)).toBeUndefined();
  });
});

describe("pickNewSessionModel", () => {
  // 回归（2026-11-17，用户报「通道对接过来的角色没用角色配置页的默认模型」）：
  // 旧实现读全局 currentAgent.defaultModel，IM 通道指定了角色 A 而桌面激活的是
  // 角色 B 时，新话题拿的是 B 的默认（或全局 settings.model）。
  const agentModel = { provider: "anthropic", id: "claude-a" };
  const globalModel = { provider: "zai-coding-cn", id: "glm-5.3" };

  it("按会话归属角色的 defaultModel 取（高于全局默认）", () => {
    expect(pickNewSessionModel(agentModel, globalModel)).toEqual(agentModel);
  });

  it("角色没设默认 → 回落全局 settings.model", () => {
    expect(pickNewSessionModel(undefined, globalModel)).toEqual(globalModel);
    expect(pickNewSessionModel(undefined, undefined)).toBeUndefined();
  });

  it("显式 override（自动化任务）最高优先", () => {
    const override = { provider: "openai", id: "gpt-5" };
    expect(pickNewSessionModel(agentModel, globalModel, override)).toEqual(override);
  });
});
