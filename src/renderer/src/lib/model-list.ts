import type { ModelOption, ProviderModelSettings, ProviderSettings } from "../../../shared/protocol";

interface ModelListItem {
  id: string;
  name: string;
}

/**
 * 设置对话框「可用模型」列表的搜索过滤：大小写不敏感地匹配模型名称或 ID，
 * 空白查询返回原列表。OpenRouter 这类数百条模型的渠道靠它缩小范围。
 */
export function filterProviderModels<T extends ModelListItem>(models: T[], query: string): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return models;
  return models.filter((model) => model.name.toLowerCase().includes(normalized) || model.id.toLowerCase().includes(normalized));
}

/**
 * 解析模型限额编辑框的输入：空/空白 → undefined（清除覆盖，回退目录值）；
 * 正整数 → 数值；其余非法输入 → undefined。同时接受「128k / 1.5m」式的
 * 缩写，避免用户数零数到眼花。
 */
export function parseTokenLimit(input: string): number | undefined {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return undefined;
  const shorthand = trimmed.match(/^(\d+(?:\.\d+)?)(k|m)?$/u);
  if (shorthand) {
    const base = Number(shorthand[1]);
    const scale = shorthand[2] === "m" ? 1_000_000 : shorthand[2] === "k" ? 1000 : 1;
    return Number.isFinite(base) ? Math.round(base * scale) : undefined;
  }
  return undefined;
}

/** 编辑框回显：已设置的覆盖值转字符串；未设置显示空串（placeholder 承担提示）。 */
export function formatTokenLimit(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? String(value) : "";
}
/**
 * 选择器类消费方（顶栏/菜单/默认模型下拉）的目录视图：只保留启用或缺省的模型。
 * 目录本身包含被禁用的模型（设置页要还原勾选），在这里统一剔除。
 *
 * 2026-12-09 新增服务级开关：所属服务被停用（内置服务缺省停用，`providerEnabled === false`）
 * 的模型整组剔除——即使该模型自身被勾选。
 */
export function selectableCatalogModels<T extends ModelOption>(models: T[]): T[] {
  return models.filter((model) => model.enabled !== false && model.providerEnabled !== false);
}

/** 模型选择下拉的供应商分组视图（optgroup 用）。 */
export interface ProviderModelGroup<T extends ModelOption = ModelOption> {
  /** 供应商 id（目录的 provider 字段）。 */
  provider: string;
  /** 展示名：目录名优先，缺失时回退 provider id。 */
  providerName: string;
  models: T[];
}

/**
 * 把可勾选模型按供应商分组，保持首次出现顺序（与目录顺序一致）。
 * providerName 解析器用于取供应商展示名（来自 ProviderOption 目录），不传时用 id。
 */
export function groupModelsByProvider<T extends ModelOption>(
  models: T[],
  resolveProviderName: (providerId: string) => string | undefined = () => undefined
): ProviderModelGroup<T>[] {
  const groups: ProviderModelGroup<T>[] = [];
  const index = new Map<string, ProviderModelGroup<T>>();
  for (const model of models) {
    let group = index.get(model.provider);
    if (!group) {
      group = { provider: model.provider, providerName: resolveProviderName(model.provider) ?? model.provider, models: [] };
      index.set(model.provider, group);
      groups.push(group);
    }
    group.models.push(model);
  }
  return groups;
}

/**
 * 批量设置启用状态（全选/全取消）。只改 targets 命中的条目，其余保持原对象引用，
 * 与逐条 updateProviderModel 写出的 `{ enabled: boolean }` 形状一致。
 */
export function setProviderModelsEnabled<T extends ModelListItem & { enabled?: boolean }>(models: T[], targets: T[], enabled: boolean): T[] {
  if (targets.length === 0) return models;
  const targetIds = new Set(targets.map((model) => model.id));
  return models.map((model) => targetIds.has(model.id) ? { ...model, enabled } : model);
}

/**
 * 手动添加模型（设置页「手动添加」表单提交）：追加一条 `manual: true` 的启用
 * 条目。返回错误文案（string）而不是抛错——表单把它显示在输入框下方。
 * 模型 ID 必须非空且不与现有条目重复；显示名称留空回退为模型 ID。
 */
export function addManualProviderModel(models: ProviderModelSettings[], idInput: string, nameInput: string): ProviderModelSettings[] | string {
  const id = idInput.trim();
  if (!id) return "请填写模型 ID（服务商文档里的模型标识，如 gpt-4o-mini）";
  if (models.some((model) => model.id === id)) return `模型 ${id} 已在列表中`;
  const name = nameInput.trim() || id;
  return [...models, { id, name, manual: true, enabled: true }];
}

/** providerFormBlocker 的输入：设置页「保存设置」所需的最小表单状态。 */
export interface ProviderFormState {
  /** 本次填了密钥，或服务商已有保存的密钥（留空即沿用）。 */
  hasApiKey: boolean;
  isCustomProvider: boolean;
  customName: string;
  customBaseUrl: string;
  customModelId: string;
  /** 该服务商当前可勾选的模型总数（0 = 还没拉取到列表，需手动指定模型 ID）。 */
  totalModels: number;
}

/**
 * 设置页「保存设置」的必填项校验：返回第一条阻断原因，全部满足时 undefined。
 *
 * 模型勾选数**不在**校验范围内——「取消全部模型」是合法操作（清空某服务的全部模型）。
 * 旧实现把「至少勾选一个模型」当成保存前置条件，导致该服务一旦全取消就再也无法保存，
 * 用户只能整服务删除（2026-09-02 修复）。渲染端只给提示不拦截，落位逻辑交给主进程。
 */
export function providerFormBlocker(state: ProviderFormState): string | undefined {
  if (!state.hasApiKey) return "请填写 API 密钥（已保存的密钥留空即沿用）";
  if (!state.isCustomProvider) return undefined;
  if (!state.customName.trim()) return "请填写服务名称";
  if (!state.customBaseUrl.trim()) return "请填写接口地址";
  // 已拉取到模型列表时模型由勾选决定，无需模型 ID；只有空列表才要求手动指定。
  if (state.totalModels === 0 && !state.customModelId.trim()) return "请先拉取模型或填写模型 ID";
  return undefined;
}

/** 渲染端乐观副本里指向某个模型引用的最小形状（DesktopSettings 的可赋值子集）。 */
export interface ModelReferenceSettings {
  model?: { provider: string; id: string } | undefined;
  agents: { defaultModel?: { provider: string; id: string } | undefined }[];
  vision?: { provider: string; model: string; enabled?: boolean } | undefined;
}

/**
 * 保存模型勾选后的本地落位：把设置里指向该服务商「已取消勾选模型」的引用清掉
 * （全局默认模型、助手默认模型、视觉模型），与主进程 pruneDisabledModelRefs
 * 同口径。返回新对象，未命中时逐字段保持原引用（幂等）。
 *
 * 2026-09-02 教训（code-review P1）：自定义服务保存分支此前只更新 providers、
 * 不清理引用，而主进程两侧已清理并落盘——渲染端 store 的陈旧引用会在下一次
 * 「保存通用设置 / 保存 Agent / 保存视觉识别」时被整体写回磁盘，被移除的模型
 * 引用经此复活。两个保存分支都必须走同一清理，防止镜像漂移。
 */
export function pruneDisabledModelRefs<T extends ModelReferenceSettings>(
  settings: T,
  providerId: string,
  models: readonly { id: string; enabled?: boolean }[],
  providerEnabled = true
): T {
  // 服务开关关闭时等同于「全部模型不可用」（内置服务缺省关闭）。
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
 * 重建内置服务商的设置条目（记录模型勾选，可选携带接口地址/API 模式覆盖）。
 * 必须保留主进程推送设置时盖上的 keyConfigured 章（index.ts 会按凭据缓存回填）；
 * 条目尚不存在时用目录的「已配置」标记补上。否则勾一次模型，渲染端就忘了
 * 密钥已保存，保存按钮会因「无 API 密钥」被误置灰。
 */
export function buildBuiltinProviderEntry(providerId: string, existing: ProviderSettings | undefined, fallbackName: string, catalogConfigured: boolean | undefined, models: ProviderModelSettings[]): ProviderSettings {
  return {
    id: providerId,
    name: existing?.name ?? fallbackName,
    // 内置条目可选携带接口地址/API 模式覆盖（models-store 覆盖层消费），
    // 空串 = 跟随目录默认地址；api 缺省 = 跟随目录 API 模式。
    baseUrl: existing?.baseUrl ?? "",
    api: existing?.api,
    models,
    custom: false,
    // 服务启用开关：内置缺省关闭，只有显式 true 才启用（与主进程同口径）。
    ...(existing?.enabled === true ? { enabled: true as const } : {}),
    keyConfigured: existing?.keyConfigured || catalogConfigured || undefined
  };
}
