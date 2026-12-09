import type { ModelOption, ProviderSettings } from "../shared/protocol.js";
import { isPositiveInt } from "./settings.js";

export interface CatalogAuthStatus {
  configured: boolean;
  source?: string;
}

/**
 * Environment variables are inherited by Electron and are not an explicit
 * model configuration in PiDesktop. Keep them out of the desktop catalog so
 * a host shell cannot silently add an entire provider's model list.
 */
export function isDesktopConfiguredProvider(auth: CatalogAuthStatus | undefined): boolean {
  return auth?.configured === true && auth.source !== "environment";
}

/** 目录模型的最小输入形状（与 Pi `ModelRuntime.getModels()` 的条目对齐）。 */
export interface CatalogModelInput {
  provider: string;
  id: string;
  name: string;
  input: ("text" | "image")[];
  /** 目录 API 模式；仅 OpenAI 兼容两档透出到 ModelOption.api 供设置页展示。 */
  api?: "openai-completions" | "openai-responses" | string;
  /** SDK 目录的限额原值；用户在设置里手动修正后以此覆盖。 */
  contextWindow?: number;
  maxTokens?: number;
  /** 推理能力与思考等级映射（目录原值）；用户在设置里声明后以此覆盖。 */
  reasoning?: boolean;
  thinkingLevelMap?: ModelThinkingLevelMap;
}

/**
 * 单个模型的图片输入覆盖值（settings.providers 条目里用户勾选的结果）。
 * 内置服务商的 catalog 元数据滞后且不完整——尤其「拉取最新模型」新到的
 * 模型只有 id/name、输入类型克隆模板；允许用户在设置里手动标记，未标记
 * （undefined）时回退到目录元数据。自定义服务商注册时就把 imageInput 写
 * 进了 input，查出的覆盖值与之同源，行为不变。
 */
export function imageInputOverride(model: { provider?: string; id?: string }, providers: ProviderSettings[] | undefined): boolean | undefined {
  if (!model.provider || !model.id) return undefined;
  return providers?.find((provider) => provider.id === model.provider)?.models.find((item) => item.id === model.id)?.imageInput;
}

/** applyModelOverrides 的输入下界（Pi `Model` 的相关子集，避免本文件依赖 Pi 类型）。 */
export interface ModelOverrideTarget {
  provider?: string;
  id?: string;
  input: ("text" | "image")[];
  /** 目录已声明的思考等级映射（applyModelOverrides 在其上叠加用户声明）。 */
  thinkingLevelMap?: ModelThinkingLevelMap;
}

/** 与 shared/protocol 的 ThinkingLevelMap 同形（这里只取形状，避免循环依赖 Pi 类型）。 */
type ModelThinkingLevelMap = Partial<Record<string, string | null>>;

/**
 * 恢复会话时的模型落位：注册表模型 + 鉴权门槛 + settings 覆盖，一步到位。
 *
 * 为什么恢复路径不能交给 Pi（2026-08-30 教训）：Pi createAgentSession 的缺省
 * 恢复分支按 provider/id 从注册表裸取模型，绕过 applyModelOverrides——「拉取
 * 模型」注入覆盖层的新模型只带模板克隆的限额（glm-5.3-flash 落了模板
 * glm-4.5 的 204800），重启后 settings 修正的 1000000 全部丢失，上下文占用
 * 显示与自动压缩阈值同时失准。鉴权门槛与 Pi 恢复分支一致：模型不在注册表
 * 或未配置鉴权时返回 undefined，让 Pi 走自己的 findInitialModel 回退与
 * modelFallbackMessage。
 */
export function resolveRestoredSessionModel<T extends ModelOverrideTarget>(registryModel: T | undefined, hasConfiguredAuth: boolean, providers: ProviderSettings[] | undefined): T | undefined {
  if (!registryModel || !hasConfiguredAuth) return undefined;
  return applyModelOverrides(registryModel, providers);
}

/** 模型引用（provider + id，与 `AgentProfile.defaultModel` / `settings.model` 同形）。 */
export interface ModelRef {
  provider: string;
  id: string;
}

/**
 * 新会话的模型来源优先级：显式 override（自动化任务）→ **会话归属角色**的 defaultModel → 全局 `settings.model`。
 *
 * 为什么必须传角色默认而不是读“当前激活角色”（2026-11-17 用户报障）：`createSession` 的
 * recordAgent 可能是别的角色（IM 通道的 `agentId`、跨角色派发、自动化），旧实现读全局
 * `currentAgent` ⇒ 通道指定了角色 A，新话题却用桌面当前角色 B 的默认模型（或全局默认）。
 */
export function pickNewSessionModel(
  agentDefault: ModelRef | undefined,
  globalDefault: ModelRef | undefined,
  override?: ModelRef
): ModelRef | undefined {
  return override ?? agentDefault ?? globalDefault;
}

/**
 * 把设置里的用户修正（token 限额、图片输入标记）覆盖到目录 Model 上；命中
 * 任何覆盖时返回浅克隆，绝不改动共享的运行时对象。图片输入标记必须落到
 * Model.input 本身：Pi 的各 API 适配器每次请求都按 model.input 把图片降级成
 * "(image omitted: …)" 占位文本，只改应用侧的 hasImageInput 判定挡不住它。
 * 覆盖是双向的：true 补上 image，false 摘掉（目录误报多模态时封住）。
 */
export function applyModelOverrides<T extends ModelOverrideTarget>(model: T, providers: ProviderSettings[] | undefined): T {
  const entry = providers?.find((provider) => provider.id === model.provider)?.models.find((item) => item.id === model.id);
  if (!entry) return model;
  const contextWindow = isPositiveInt(entry.contextWindow) ? entry.contextWindow : undefined;
  const maxTokens = isPositiveInt(entry.maxTokens) ? entry.maxTokens : undefined;
  const hasImage = model.input.includes("image");
  const input = entry.imageInput === true && !hasImage
    ? [...model.input, "image" as const]
    : entry.imageInput === false && hasImage
      ? model.input.filter((kind) => kind !== "image")
      : undefined;
  // 思考等级声明同样落到 Model 本身：Pi 的 clampThinkingLevel / 各 API 适配器
  // 都直接读 model.thinkingLevelMap，只改应用侧菜单挡不住 session.setThinkingLevel
  // 把「很高」静默降级回 high（那正是用户报的「选了没反应」）。
  const thinkingLevelMap = entry.thinkingLevelMap;
  const overridesThinking = thinkingLevelMap !== undefined && hasThinkingLevelOverride(model.thinkingLevelMap, thinkingLevelMap);
  if (contextWindow === undefined && maxTokens === undefined && input === undefined && !overridesThinking) return model;
  return {
    ...model,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(input !== undefined ? { input: input as T["input"] } : {}),
    ...(overridesThinking ? { thinkingLevelMap: { ...model.thinkingLevelMap, ...thinkingLevelMap } } : {})
  };
}

/** 声明的映射是否真的改变了生效结果（全等于目录值时返回 false，保持对象引用）。 */
function hasThinkingLevelOverride(existing: ModelThinkingLevelMap | undefined, declared: ModelThinkingLevelMap): boolean {
  return Object.entries(declared).some(([level, mapped]) => (existing as Record<string, unknown> | undefined)?.[level] !== mapped);
}

/**
 * 服务启用判定（2026-12-09 新增的「内置服务启用开关」）。
 *
 * 口径：
 * - 内置服务（`custom: false`）**缺省关闭**——只有设置页显式勾选才 `true`；
 * - 自定义服务商（`custom` 缺省 / true）恒启用，本字段对它不落键；
 * - settings.providers 里没有该服务的条目时按内置默认关闭处理（内置服务没有条目
 *   = 用户还没在设置页启用过它，自然不该出现在任何模型选择入口）。
 * - `providers === undefined`（设置尚未下发，理论上只在 initialize 之前）按旧口径
 *   放行，避免把「未知」误判成「停用」。
 */
export function isProviderEnabled(providerId: string, providers: ProviderSettings[] | undefined): boolean {
  if (!providers) return true;
  const stored = providers.find((provider) => provider.id === providerId);
  if (!stored) return false;
  return stored.custom === false ? stored.enabled === true : true;
}

/**
 * 模型在设置里的启用状态（与 buildCatalogModels 的 `enabled` 标注同源口径）：
 * 服务商或模型未出现在 settings.providers 里时视为启用（协议缺省即启用），
 * 只有显式 `enabled === false`（设置页取消勾选）才算禁用。
 *
 * **服务总开关优先**：所属服务被停用（内置服务缺省即停用）时一律 false，
 * 即使该模型自身被勾选——这正是「没勾服务开关，里面勾了模型也不显示」。
 */
export function isModelEnabled(providerId: string, modelId: string, providers: ProviderSettings[] | undefined): boolean {
  if (!isProviderEnabled(providerId, providers)) return false;
  const stored = providers?.find((provider) => provider.id === providerId)?.models.find((model) => model.id === modelId);
  return stored ? stored.enabled !== false : true;
}

/**
 * 从候选模型里挑一个「鉴权已配置 + 未被取消勾选」的落位模型（可排除某服务商）。
 *
 * 取消全部模型（=清空某服务商的模型，2026-09 修复前无法保存）后，正在使用该
 * 服务商的会话需要地方可去；旧回退写法只看鉴权不看勾选，会把会话切到一个
 * 已被用户取消勾选的模型上。
 */
export function pickFallbackModel<T extends { provider: string; id: string }>(
  candidates: readonly T[],
  providers: ProviderSettings[] | undefined,
  isConfigured: (providerId: string) => boolean,
  excludeProviderId?: string
): T | undefined {
  return candidates.find((model) => model.provider !== excludeProviderId
    && isConfigured(model.provider)
    && isModelEnabled(model.provider, model.id, providers));
}

/** 设置里指向某个模型引用的最小形状（DesktopSettings 的可赋值子集）。 */
export interface ModelReferenceHolder {
  model?: { provider: string; id: string } | undefined;
  agents: { defaultModel?: { provider: string; id: string } | undefined }[];
  vision?: { provider: string; model: string; enabled?: boolean } | undefined;
}

/**
 * 取消勾选落位：把所有指向该服务商「被禁用模型」的引用清掉（全局默认模型、
 * 助手默认模型、视觉模型）。返回新对象，未命中时逐字段保持原引用（幂等）。
 *
 * 服务商/models 未出现在 settings.providers 时视为启用（口径同 buildCatalogModels）；
 * 只有显式 enabled === false 才算被禁用。
 */
export function pruneDisabledModelRefs<T extends ModelReferenceHolder>(
  settings: T,
  providerId: string,
  models: readonly { id: string; enabled?: boolean }[],
  providerEnabled = true
): T {
  // 服务被停用时等同于「全部模型不可用」：默认模型/助手默认/视觉引用一并失效，
  // 否则重启后重建会话又会拉起一个不可见的模型。
  const enabledIds = new Set(providerEnabled ? models.filter((model) => model.enabled !== false).map((model) => model.id) : []);
  const removed = (ref: { provider: string; id: string } | undefined): boolean => Boolean(ref && ref.provider === providerId && !enabledIds.has(ref.id));
  const next = { ...settings } as T;
  if (removed(next.model)) next.model = undefined;
  if (next.agents.some((agent) => removed(agent.defaultModel))) {
    next.agents = next.agents.map((agent) => removed(agent.defaultModel) ? { ...agent, defaultModel: undefined } : agent);
  }
  if (next.vision && next.vision.provider === providerId && !enabledIds.has(next.vision.model) && next.vision.enabled !== false) {
    next.vision = { ...next.vision, enabled: false };
  }
  return next;
}

/**
 * 构建推送给渲染端的模型目录：不剔除被禁用的模型，而是逐条标注 enabled。
 *
 * 历史教训（2026-08-24）：旧实现直接 filter 掉 settings.providers 里
 * enabled === false 的模型——顶栏模型选择器因此正确地只显示启用的模型，
 * 但设置对话框「可用模型」列表也从这份目录构建，导致筛选保存后重进设置页
 * 目录只剩上次启用的几个（搜索框因 length ≤ 8 消失、其余模型不可见）。
 * 现在目录永远完整，勾选状态随条目下发；选择器类消费方自行过滤
 * enabled !== false。未出现在 settings.providers 的服务商/模型视为启用，
 * 不写 enabled 字段（协议缺省即启用）。
 */
export function buildCatalogModels(models: readonly CatalogModelInput[], providers: ProviderSettings[] | undefined, configuredProviders: ReadonlySet<string>): ModelOption[] {
  return models.map((model) => {
    const stored = providers?.find((provider) => provider.id === model.provider)?.models.find((item) => item.id === model.id);
    // API 模式展示：设置覆盖优先，否则目录两档值（anthropic-messages 等其他模式不展示）。
    const api = stored?.api ?? (model.api === "openai-completions" || model.api === "openai-responses" ? model.api : undefined);
    // 思考等级声明的生效值：设置里用户声明优先，否则回退目录声明（口径同
    // imageInput / token 限额）。reasoning 同构透出，让菜单能直接显示
    // 「该模型不支持思考」而不是把七档全置灰得莫名其妙。
    const thinkingLevelMap = stored?.thinkingLevelMap ?? model.thinkingLevelMap;
    return {
      provider: model.provider,
      id: model.id,
      name: model.name,
      configured: configuredProviders.has(model.provider),
      input: model.input,
      // 目录元数据可被设置里的手动标记覆盖（内置服务商拉取的新模型没有输入类型信息，靠用户勾选）。
      imageInput: stored?.imageInput ?? model.input.includes("image"),
      // 同理，token 限额与思考等级声明的手动修正优先于目录原值。
      ...(isPositiveInt(stored?.contextWindow) || isPositiveInt(model.contextWindow) ? { contextWindow: stored?.contextWindow ?? model.contextWindow } : {}),
      ...(isPositiveInt(stored?.maxTokens) || isPositiveInt(model.maxTokens) ? { maxTokens: stored?.maxTokens ?? model.maxTokens } : {}),
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      ...(stored?.thinkingLevelMap ?? model.thinkingLevelMap ? { thinkingLevelMap: stored?.thinkingLevelMap ?? model.thinkingLevelMap } : {}),
      ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      ...(api ? { api } : {}),
      ...(stored ? { enabled: stored.enabled !== false } : {}),
      // 服务级开关随目录下发（内置缺省关闭）；选择器类消费方据此整组隐藏。
      // 只在服务被停用时写 false，避免给自定义服务商平白加字段。
      ...(isProviderEnabled(model.provider, providers) ? {} : { providerEnabled: false })
    };
  });
}
