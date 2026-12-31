import { mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  JEV_DEFAULT_BASE_URL,
  JEV_DEFAULT_MAX_STEPS,
  JEV_DEFAULT_MODEL,
  JEV_MAX_STEPS_LIMIT,
  THEME_PRESET_IDS
} from "../shared/protocol.js";
import { normalizeThinkingLevelMap } from "../shared/thinking-levels.js";
import { normalizeShortcuts } from "../shared/shortcuts.js";
import { normalizeCompactionSettings } from "../shared/compaction.js";
import { normalizePastedTextFoldSettings } from "../shared/pasted-text.js";
import { parseImSettings } from "../shared/im.js";
import { normalizePersonalSettings } from "../shared/personal.js";
import { normalizeRemoteSettings } from "../shared/remote.js";
import { normalizeCodexCliSettings } from "../shared/codex.js";
import { normalizeAvatarDataUrl } from "../shared/avatar.js";
import { normalizeAntigravityCliSettings } from "../shared/antigravity.js";
import { normalizeIntranetUpdateSettings } from "../shared/intranet-update.js";
import { normalizeArchivedSessionPaths, normalizePinnedSessionPaths } from "./session-scope.js";
import type {
  AccessMode,
  AgentProfile,
  AppearanceBlurMode,
  AppearanceSettings,
  BrowserSettings,
  BuiltinToolName,
  CheckpointSettings,
  ComputerSettings,
  CustomThemeDefinition,
  CustomThemeMarketMeta,
  DesktopSettings,
  ProviderApiMode,
  DivBubbleMode,
  HooksSettings,
  InterfaceTuning,
  JevSettings,
  MemoryAutoOrganizeSettings,
  MemorySettings,
  ImSettings,
  SkillStoreIntranetSettings,
  GalleryMarketSettings,
  ThemeMarketSettings,
  IntranetUpdateSettings,
  SshSettings,
  ProviderModelSettings,
  ProviderSettings,
  ThemeAssetMap,
  ThemePresetId,
  ThinkingLevel,
  VisionSettings,
  WallpaperOpacityOverrides,
  BubbleOpacityOverrides,
  PanelOpacityOverrides
} from "../shared/protocol.js";

export const BUILTIN_TOOLS: BuiltinToolName[] = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
export const DEFAULT_AGENT_ID = "default";
export const CUSTOM_PROVIDER_ID = "chatanytime-openai-compatible";

export function normalizeAccessMode(value: unknown): AccessMode {
  return value === "read-only" || value === "workspace" || value === "full" ? value : "ask";
}

/**
 * opt-in 内建工具（当前仅 powershell）：存量 Agent 配置缺键时默认关闭，
 * 其余工具沿用「缺省开启」语义——升级不改变既有 Agent 的工具集与请求前缀。
 */
export function defaultToolEnabled(tool: BuiltinToolName): boolean {
  return tool !== "powershell";
}

export function defaultTools(): Record<BuiltinToolName, boolean> {
  return Object.fromEntries(BUILTIN_TOOLS.map((tool) => [tool, defaultToolEnabled(tool)])) as Record<BuiltinToolName, boolean>;
}

export function createDefaultAgent(): AgentProfile {
  return {
    id: DEFAULT_AGENT_ID,
    name: "默认助手",
    description: "统筹规划、委派协作与代码交付的默认开发助手",
    systemPrompt: "你是 CA 的默认开发助手。处理任务前先厘清现状与边界，再决定最合适的执行方式：简单明确的改动直接完成并验证；中等独立子任务可善用 delegate_agent 按角色委派探索/实现/测试/审查（返工优先 resumeSessionId 续接）；跨模块复杂大任务优先先规划拆解，在团队模式下作为 Team Lead 拆分任务板并按角色派发实现与独立验证，最终核验交付质量。",
    divMode: "auto",
    defaultThinkingLevel: "medium",
    tools: defaultTools()
  };
}

const DENSITY_OPTIONS: readonly InterfaceTuning["density"][] = ["compact", "comfortable", "relaxed"];
const RADIUS_OPTIONS: readonly InterfaceTuning["radius"][] = ["square", "small", "medium", "round"];
const CHAT_STYLE_OPTIONS: readonly InterfaceTuning["chatStyle"][] = ["editorial", "bubble"];
const BLUR_MODES: readonly AppearanceBlurMode[] = ["auto", "on", "off"];

/**
 * 校验毛玻璃档位：只接受三态枚举，其余（含缺失/旧配置里的脏值）一律丢弃。
 * 缺省（undefined）= auto 语义，磁盘上就不写这个字段。
 */
export function normalizeAppearanceBlur(value: unknown): AppearanceBlurMode | undefined {
  return BLUR_MODES.includes(value as AppearanceBlurMode) ? value as AppearanceBlurMode : undefined;
}

/**
 * 校验运行时界面微调（密度/圆角）：只保留合法枚举值，非法/缺失丢弃。
 * 缺省返回 undefined（跟随主题默认视觉），与 AppearanceSettings.tune 可选语义一致。
 */
export function normalizeInterfaceTuning(value: unknown): InterfaceTuning | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const tune: InterfaceTuning = {};
  if (DENSITY_OPTIONS.includes(source.density as InterfaceTuning["density"])) tune.density = source.density as InterfaceTuning["density"];
  if (RADIUS_OPTIONS.includes(source.radius as InterfaceTuning["radius"])) tune.radius = source.radius as InterfaceTuning["radius"];
  if (CHAT_STYLE_OPTIONS.includes(source.chatStyle as InterfaceTuning["chatStyle"])) tune.chatStyle = source.chatStyle as InterfaceTuning["chatStyle"];
  return Object.keys(tune).length > 0 ? tune : undefined;
}

export function defaultAppearance(): AppearanceSettings {
  return {
    theme: "system",
    themePreset: "default",
    customCss: "",
    customThemes: [],
    motion: true,
    showThinking: true,
    showGalleryWall: true
  };
}

function clampOpacity(value: unknown): number | undefined {
  const raw = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim()
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : undefined;
}

/**
 * 透明度覆盖（气泡 / 面板）的读回口径：只保留 `light` / `dark` 两个键里的有限数字，
 * 钳到 0–1；其余（缺失 / 脏值 / 旧嵌套形状）一律丢弃，全空则不写字段。
 *
 * 与 `normalizeWallpaperOpacity` 分开是有意的：后者还要兼容历史 `themeOverrides`
 * 的嵌套形状（`{ light: { wallpaperOpacity } }`），气泡/面板从来没有那种旧格式。
 */
export function normalizeOpacityOverrides(value: unknown): BubbleOpacityOverrides & PanelOpacityOverrides | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const result: { light?: number; dark?: number } = {};
  for (const mode of ["light", "dark"] as const) {
    const opacity = clampOpacity(source[mode]);
    if (opacity !== undefined) result[mode] = opacity;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Accepts the current { light: 0.4 } shape and, for migration, the legacy
 * themeOverrides shape { light: { wallpaperOpacity: 0.4, ...colors } }.
 */
export function normalizeWallpaperOpacity(value: unknown): WallpaperOpacityOverrides | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const result: WallpaperOpacityOverrides = {};
  for (const mode of ["light", "dark"] as const) {
    const modeSource = source[mode];
    const direct = clampOpacity(modeSource);
    const nested = modeSource && typeof modeSource === "object"
      ? clampOpacity((modeSource as Record<string, unknown>).wallpaperOpacity)
      : undefined;
    const opacity = direct ?? nested;
    if (opacity !== undefined) result[mode] = opacity;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeCustomThemeMarketMeta(value: unknown): CustomThemeMarketMeta | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const slug = typeof raw.slug === "string" && raw.slug.trim() ? raw.slug.trim().toLowerCase().slice(0, 64) : undefined;
  const version = typeof raw.version === "string" && raw.version.trim() ? raw.version.trim().slice(0, 32) : undefined;
  if (!slug || !version) return undefined;
  const author = typeof raw.author === "string" && raw.author.trim() ? raw.author.trim().slice(0, 80) : undefined;
  const description = typeof raw.description === "string" && raw.description.trim() ? raw.description.trim().slice(0, 500) : undefined;
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean))].slice(0, 8)
    : undefined;
  const marketBaseUrl = typeof raw.marketBaseUrl === "string" && /^https?:\/\//iu.test(raw.marketBaseUrl.trim())
    ? raw.marketBaseUrl.trim().replace(/\/+$/u, "")
    : undefined;
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : undefined;
  return {
    slug,
    version,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(marketBaseUrl ? { marketBaseUrl } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {})
  };
}

export function normalizeCustomThemes(value: unknown): CustomThemeDefinition[] {
  if (!Array.isArray(value)) return [];
  const usedIds = new Set<string>();
  return value.flatMap((item, index) => {
    if (!item || typeof item !== "object") return [];
    const source = item as Record<string, unknown>;
    const css = typeof source.css === "string" ? source.css : "";
    if (!css.trim()) return [];
    const name = typeof source.name === "string" && source.name.trim() ? source.name.trim() : `自定义主题 ${index + 1}`;
    const baseId = typeof source.id === "string" && source.id.trim() ? source.id.trim() : `custom-${index + 1}`;
    const assets = normalizeThemeAssets(source.assets);
    const market = normalizeCustomThemeMarketMeta(source.market);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
    usedIds.add(id);
    return [{ id, name, css, ...(Object.keys(assets).length > 0 ? { assets } : {}), ...(market ? { market } : {}) }];
  });
}

const THEME_ASSET_DATA_PATTERN = /^data:(?:image|font)\/|application\/(?:font-woff|x-font-woff|vnd\.ms-fontobject)\//iu;

/** 用户手动修正的 token 限额只接受正整数（既当存储过滤，也当运行时防线）。 */
export function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER;
}

export function normalizeThemeAssets(value: unknown): ThemeAssetMap {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([path, data]) => {
    const normalizedPath = path.trim().replaceAll("\\", "/").replace(/^\.\/+?/u, "").toLowerCase();
    return normalizedPath && typeof data === "string" && THEME_ASSET_DATA_PATTERN.test(data) ? [[normalizedPath, data]] : [];
  }));
}

/** Div 气泡模式三档迁移：合法枚举保留；旧版 boolean true→always；其余（false/缺省/非法）→off。 */
export function normalizeDivBubbleMode(value: unknown): DivBubbleMode {
  if (value === "auto" || value === "always" || value === "off") return value;
  return value === true ? "always" : "off";
}

export function normalizeSkillOverrides(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([rawId, enabled]) => {
    const id = rawId.trim();
    return id.startsWith("skill:") && id.length <= 256 && typeof enabled === "boolean" ? [[id, enabled]] : [];
  }));
}

/**
 * 角色级能力工具 overlay（browser / ssh / mcp:<server>）的读回：
 * 键必须是合法键且值为 boolean，其余丢弃；空对象不落盘。
 *
 * 缺省语义：browser / ssh / mcp:<server> 都是**缺省即启用**（true 不存），只存显式禁用，
 * 与 skillOverrides 同构；现有角色升级后行为零变化。已下线能力的旧键（如 workflow）
 * 在这里被静默丢弃，下一次写盘即从 settings.json 抹掉。
 */
export function normalizeToolOverrides(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([rawKey, enabled]) => {
    const key = rawKey.trim();
    const legal = key === "browser" || key === "ssh" || (key.startsWith("mcp:") && key.length > 4);
    return legal && typeof enabled === "boolean" ? [[key, enabled]] : [];
  }));
}

export function normalizeAgent(agent: (Omit<Partial<AgentProfile>, "tools"> & { tools?: Partial<Record<BuiltinToolName, boolean>> }) | undefined): AgentProfile {
  const fallback = createDefaultAgent();
  const sourceTools = (agent?.tools ?? {}) as Partial<Record<BuiltinToolName, boolean>>;
  const skillOverrides = normalizeSkillOverrides(agent?.skillOverrides);
  const toolOverrides = normalizeToolOverrides(agent?.toolOverrides);
  const avatar = normalizeAvatarDataUrl(agent?.avatar);
  return {
    id: String(agent?.id || fallback.id),
    name: String(agent?.name || fallback.name),
    description: String(agent?.description ?? ""),
    ...(avatar ? { avatar } : {}),
    systemPrompt: String(agent?.systemPrompt ?? (agent?.id === DEFAULT_AGENT_ID ? fallback.systemPrompt : "")),
    // 三档迁移：合法枚举原样保留（幂等）；旧版 boolean true → always、false/缺省/非法 → off。
    divMode: normalizeDivBubbleMode(agent?.divMode),
    defaultModel: agent?.defaultModel,
    defaultThinkingLevel: agent?.defaultThinkingLevel ?? fallback.defaultThinkingLevel,
    tools: Object.fromEntries(BUILTIN_TOOLS.map((tool) => [tool, sourceTools[tool] ?? defaultToolEnabled(tool)])) as Record<BuiltinToolName, boolean>,
    ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
    ...(Object.keys(toolOverrides).length > 0 ? { toolOverrides } : {}),
    archived: Boolean(agent?.archived)
  };
}

export function normalizeProvider(provider: Partial<ProviderSettings>): ProviderSettings {
  const normalizeApiMode = (value: unknown): ProviderApiMode | undefined =>
    value === "openai-completions" || value === "openai-responses" ? value : undefined;
  const models = Array.isArray(provider.models)
    ? provider.models
      .filter((model) => model && typeof model.id === "string" && model.id.trim())
      .map((model) => ({
        id: model.id.trim(),
        name: String(model.name || model.id).trim() || model.id.trim(),
        imageInput: model.imageInput,
        // 模型级 API 模式覆盖：白名单两档，非法值丢弃（不流入运行时）。
        ...(normalizeApiMode(model.api) ? { api: normalizeApiMode(model.api) } : {}),
        // 用户手动修正的 token 限额：仅保留合法正整数，避免非法值流入运行时。
        ...(isPositiveInt(model.contextWindow) ? { contextWindow: model.contextWindow } : {}),
        ...(isPositiveInt(model.maxTokens) ? { maxTokens: model.maxTokens } : {}),
        // 思考等级声明：只保留合法档位键与非空字符串/null 取值（非法值丢弃 = 该档位回到未声明）。
        ...(normalizeThinkingLevelMap(model.thinkingLevelMap) ? { thinkingLevelMap: normalizeThinkingLevelMap(model.thinkingLevelMap) } : {}),
        // 手动添加标记：决定上游刷新/覆盖层同步时该条目是否被保留。
        ...(model.manual === true ? { manual: true as const } : {}),
        enabled: model.enabled !== false
      }))
    : [];
  return {
    id: String(provider.id || CUSTOM_PROVIDER_ID),
    name: String(provider.name || "自定义 OpenAI 服务"),
    baseUrl: String(provider.baseUrl || "").trim().replace(/\/+$/u, ""),
    models,
    // 服务商级 API 模式覆盖：白名单两档，非法值丢弃（缺省按 openai-completions 解析）。
    ...(normalizeApiMode(provider.api) ? { api: normalizeApiMode(provider.api) } : {}),
    ...(provider.custom === false ? { custom: false as const } : {}),
    // 内置服务启用开关：只对内置条目有意义，且**缺省 = 关闭**（只有显式 true 才算启用）。
    // 必须在这里读回，否则下一次任何设置写入会把它从磁盘抹掉（migrateSettings 唯一读入口纪律）。
    ...(provider.custom === false && provider.enabled === true ? { enabled: true as const } : {})
  };
}

/** Merge an upstream refresh without losing local capability or visibility choices. */
export function mergeProviderModels(existing: ProviderModelSettings[], fetched: ProviderModelSettings[]): ProviderModelSettings[] {
  const previous = new Map(existing.map((model) => [model.id, model]));
  const merged = fetched.map((model) => {
    const old = previous.get(model.id);
    return {
      ...model,
      imageInput: old?.imageInput ?? model.imageInput,
      // 用户手动修正过的 API 模式/限额/思考等级在上游刷新后保持不变。
      api: old?.api ?? model.api,
      contextWindow: old?.contextWindow ?? model.contextWindow,
      maxTokens: old?.maxTokens ?? model.maxTokens,
      thinkingLevelMap: old?.thinkingLevelMap ?? model.thinkingLevelMap,
      // 手动添加的模型与上游同名命中：保留 manual 标记（用户仍可删行）。
      manual: old?.manual || model.manual || undefined,
      enabled: old ? old.enabled !== false : model.enabled === true
    };
  });
  // 手动添加且上游没有的模型整条保留（拉取是「合并手动条目」而不是整体替换）；
  // 其余本地多余条目（上游已下架的旧拉取结果）仍按上游列表丢弃。
  const fetchedIds = new Set(fetched.map((model) => model.id));
  const manualExtras = existing.filter((model) => model.manual === true && !fetchedIds.has(model.id));
  return [...merged, ...manualExtras];
}

export function normalizeDefaultModel(value: unknown): DesktopSettings["model"] {
  if (!value || typeof value !== "object") return undefined;
  const model = value as Record<string, unknown>;
  if (typeof model.provider !== "string" || typeof model.id !== "string" || !model.provider.trim() || !model.id.trim()) return undefined;
  return { provider: model.provider.trim(), id: model.id.trim() };
}

export function normalizeVision(value: unknown): VisionSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const provider = typeof source.provider === "string" ? source.provider.trim() : "";
  const model = typeof source.model === "string" ? source.model.trim() : "";
  const prompt = typeof source.prompt === "string" && source.prompt.trim() ? source.prompt.trim() : undefined;
  const normalized = { enabled: source.enabled === true, provider, model, ...(prompt ? { prompt } : {}) };
  return normalized.enabled || provider || model ? normalized : undefined;
}

/** 字段缺省视为启用；消费方统一用 `settings.memory?.enabled !== false` 判断。 */
export function normalizeMemory(value: unknown): MemorySettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const enabled = source.enabled !== false;
  const historySearchEnabled = typeof source.historySearchEnabled === "boolean" ? source.historySearchEnabled : undefined;
  let autoOrganize: MemoryAutoOrganizeSettings | undefined;
  if (source.autoOrganize && typeof source.autoOrganize === "object" && !Array.isArray(source.autoOrganize)) {
    const rawAuto = source.autoOrganize as Record<string, unknown>;
    const autoEnabled = rawAuto.enabled !== false;
    const llmEnabled = typeof rawAuto.llmEnabled === "boolean" ? rawAuto.llmEnabled : undefined;
    const model = normalizeDefaultModel(rawAuto.model);
    const rawCooldown = typeof rawAuto.cooldownHours === "number" && Number.isFinite(rawAuto.cooldownHours)
      ? Math.min(168, Math.max(1, Math.round(rawAuto.cooldownHours)))
      : undefined;
    autoOrganize = {
      enabled: autoEnabled,
      ...(llmEnabled !== undefined ? { llmEnabled } : {}),
      ...(model ? { model } : {}),
      ...(rawCooldown !== undefined ? { cooldownHours: rawCooldown } : {})
    };
  }
  return {
    enabled,
    ...(historySearchEnabled !== undefined ? { historySearchEnabled } : {}),
    ...(autoOrganize ? { autoOrganize } : {})
  };
}

/** 钩子总开关，语义与 memory 相同：缺省视为启用。 */
export function normalizeHooks(value: unknown): HooksSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  return { enabled: (value as Record<string, unknown>).enabled !== false };
}

/**
 * 浏览器自动化总开关 + 人工下载偏好（默认保存目录 / 是否每次询问）。
 * 总闸缺省视为启用；下载目录只接受 trim 后非空的字符串，询问开关只接受 boolean
 * ——坏字段各自丢弃，绝不因为一个坏字段丢掉整条记录（`normalizeJev` 同款纪律）。
 */
export function normalizeBrowser(value: unknown): BrowserSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const downloadDir = typeof raw.downloadDir === "string" && raw.downloadDir.trim() ? raw.downloadDir.trim() : undefined;
  return {
    enabled: raw.enabled !== false,
    ...(downloadDir ? { downloadDir } : {}),
    ...(typeof raw.downloadAsk === "boolean" ? { downloadAsk: raw.downloadAsk } : {})
  };
}

/**
 * `settings.save` 里 browser 的合并口径：`enabled` 取本次提交，人工下载偏好
 * （downloadDir / downloadAsk）**保留主进程已存的值**。
 *
 * 为什么不是直接赋值：设置页提交的是渲染端本地 `settings.browser` 整体对象，而
 * 下载目录是在浏览器面板里改的、由主进程直接落盘——渲染端那份没有它。直接赋值
 * 会让用户在设置页保存任意其他项时静默抹掉下载配置（与 2026-09-21 jev 丢失同型）。
 */
export function mergeBrowserSettings(next: BrowserSettings | undefined, current: BrowserSettings | undefined): BrowserSettings | undefined {
  if (!next && !current) return undefined;
  const downloadDir = current?.downloadDir ?? next?.downloadDir;
  const downloadAsk = current?.downloadAsk ?? next?.downloadAsk;
  return {
    enabled: next?.enabled ?? current?.enabled ?? true,
    ...(downloadDir ? { downloadDir } : {}),
    ...(downloadAsk === undefined ? {} : { downloadAsk })
  };
}

/**
 * 人工下载偏好的单点写入（浏览器面板的「更改保存位置 / 每次询问」开关调用）。
 * 只动这两个字段，`enabled` 与未知字段原样保留。
 */
export function withBrowserDownloadPrefs(current: BrowserSettings | undefined, patch: { dir?: string; ask?: boolean }): BrowserSettings {
  const next: BrowserSettings = {
    enabled: current?.enabled !== false,
    ...(current?.downloadDir ? { downloadDir: current.downloadDir } : {}),
    ...(current?.downloadAsk === undefined ? {} : { downloadAsk: current.downloadAsk })
  };
  if (patch.dir !== undefined) {
    const dir = patch.dir.trim();
    if (dir) next.downloadDir = dir;
    else delete next.downloadDir;
  }
  if (patch.ask !== undefined) next.downloadAsk = patch.ask;
  return next;
}

/** 电脑控制总闸，语义与 browser 相同：缺省视为启用（设置页可下架）。
 *  注意：它只决定「能不能用」；能不能注入工具还看会话级 computerMode。 */
export function normalizeComputer(value: unknown): ComputerSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  return {
    enabled: raw.enabled !== false,
    ...(raw.livePreview === false ? { livePreview: false } : {}),
    ...(raw.codeMode === true ? { codeMode: true } : {}),
    ...(raw.groundingVlm === true ? { groundingVlm: true } : {})
  };
}

/** checkpoint 回滚总开关，语义与 memory/hooks/browser 相同：缺省视为启用。 */
export function normalizeCheckpoint(value: unknown): CheckpointSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  return { enabled: (value as Record<string, unknown>).enabled !== false };
}

/**
 * SSH 能力总闸（含 AI 工具）与首连指纹策略：缺省 = 启用 + 不自动信任 + 不允许 AI 输密码。
 *
 * 本函数是这三个字段的**唯一读入口**（migrateSettings 消费）：漏读
 * autoTrustFingerprint / allowAiPassword 等于「保存后重启即丢」，而且下一次任何设置
 * 写入会把它从磁盘一并抹掉（同 pinnedSessionPaths 的纪律）。
 */
export function normalizeSsh(value: unknown): SshSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  return {
    enabled: raw.enabled !== false,
    autoTrustFingerprint: raw.autoTrustFingerprint === true,
    allowAiPassword: raw.allowAiPassword === true
  };
}

/**
 * Jev 配置规范化。与其它总闸最大的不同：`enabled` **缺省 = 关闭**
 * （`=== true` 才算开），因为它是内网拿不到的增强选项——未开就不该付工具描述的前缀成本。
 *
 * 非法/缺失字段一律回落默认值而不是丢弃整条配置：用户在设置页改了一项不该把其它项清零。
 * 全未填充且未开启时返回 undefined，让 settings.json 保持干净（同 normalizeVision 的收敛口径）。
 */
export function normalizeJev(value: unknown): JevSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const enabled = source.enabled === true;
  const baseUrl = typeof source.baseUrl === "string" && source.baseUrl.trim()
    ? source.baseUrl.trim().replace(/\/+$/, "")
    : JEV_DEFAULT_BASE_URL;
  const model = typeof source.model === "string" && source.model.trim() ? source.model.trim() : JEV_DEFAULT_MODEL;
  const textProvider = typeof source.textProvider === "string" ? source.textProvider.trim() : "";
  const textModel = typeof source.textModel === "string" ? source.textModel.trim() : "";
  const rawSteps = typeof source.maxSteps === "number" && Number.isFinite(source.maxSteps) ? Math.round(source.maxSteps) : JEV_DEFAULT_MAX_STEPS;
  const maxSteps = Math.min(JEV_MAX_STEPS_LIMIT, Math.max(1, rawSteps));
  if (!enabled && !textProvider && !textModel && source.baseUrl === undefined && source.model === undefined && source.maxSteps === undefined) return undefined;
  return {
    enabled,
    baseUrl,
    model,
    textProvider,
    textModel,
    maxSteps,
    autoPilot: source.autoPilot !== false
  };
}

/**
 * IM 通道配置净化（`settings.im`）。字段级规则全在 `shared/im.ts`
 * （渲染端草稿校验共用同一份），这里只做「唯一读入口」的转发。
 *
 * 漏在 migrateSettings 里读回 = 下一次任意设置写入就把它从磁盘抹掉
 * （pinnedSessionPaths / ssh / jev / intranetStore 都踩过同一个坑）。
 */
export function normalizeIm(value: unknown): ImSettings | undefined {
  return parseImSettings(value);
}

/**
 * 内网 Skill 商店配置规范化（`settings.intranetStore`）。
 * 只接受 http/https 的绝对地址（允许路径前缀，例如 http://corp.local/store）；
 * 去掉尾部斜杠。非法/空值返回 undefined —— 坏字段丢弃，绝不因为一个坏地址丢掉整条记录。
 * 这个函数是**唯一读入口**：漏在 migrateSettings 里读回，下一次任意设置写入就会把它从磁盘抹掉
 * （pinnedSessionPaths / ssh / jev 都踩过同一个坑）。
 */
export function normalizeIntranetStore(value: unknown): SkillStoreIntranetSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const baseUrlRaw = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  if (!baseUrlRaw) return undefined;
  const baseUrl = baseUrlRaw.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(baseUrl)) return undefined;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
  } catch {
    return undefined;
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : undefined;
  return { baseUrl, ...(name ? { name } : {}) };
}

/**
 * 自定义作品市场配置规范化（`settings.galleryMarket`）：
 * 内网/外网通用，允许 http/https 绝对地址（可带路径前缀或以 `.json` 结尾的静态索引）；
 * 去掉尾部斜杠、拒绝查询参数与锚点。`migrateSettings` 必须读回，否则会被任意设置写入抹掉。
 */
export function normalizeGalleryMarket(value: unknown): GalleryMarketSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const baseUrlRaw = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  if (!baseUrlRaw) return undefined;
  const baseUrl = baseUrlRaw.replace(/\/+$/u, "");
  if (!/^https?:\/\//iu.test(baseUrl)) return undefined;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    if (parsed.search || parsed.hash) return undefined;
  } catch {
    return undefined;
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : undefined;
  return { baseUrl, ...(name ? { name } : {}) };
}

/**
 * 自定义主题商店配置规范化（`settings.themeMarket`）：
 * 与作品市场共用同一套地址规则（http/https，可带 `/themes` 路径前缀或以 `.json` 结尾）；
 * `migrateSettings` 必须读回，否则会被任意设置写入抹掉。
 */
export function normalizeThemeMarket(value: unknown): ThemeMarketSettings | undefined {
  return normalizeGalleryMarket(value);
}

/**
 * 内网自动更新与运行时扩展包配置规范化（`settings.intranetUpdate`）：
 * `migrateSettings` 必须读回，否则会被任意设置写入抹掉。
 */
export function normalizeIntranetUpdate(value: unknown): IntranetUpdateSettings | undefined {
  return normalizeIntranetUpdateSettings(value);
}

// —— 每助手工作区记忆 + 默认工作区（2026-09-03 方案 B）——

/**
 * agentWorkspaces 规范化：agentId → 非空 string 路径条目保留（resolve 发生在消费侧，
 * 落盘/读回幂等），其余剔除；无合法条目时返回 undefined。
 */
export function normalizeAgentWorkspaces(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).flatMap(([agentId, path]) => {
    const trimmed = typeof path === "string" ? path.trim() : "";
    return trimmed ? [[agentId, trimmed] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * 解析默认工作区路径：custom（用户自定义）优先，否则内置目录 <agentDir>/workspace-default。
 * 纯路径解析不落盘，内置目录首次落位时由调用方经 ensureDefaultWorkspaceDir 创建。
 */
export function resolveDefaultWorkspace(agentDir: string, custom?: string): string {
  return custom ? resolve(custom) : join(agentDir, "workspace-default");
}

/**
 * 确保默认工作区目录存在（幂等，内置目录首次落位时创建；已存在/自定义路径 no-op）。
 * 返回最终目录；创建失败抛错，由调用方（pi-runtime 落位点）兜底走 landing。
 */
export function ensureDefaultWorkspaceDir(agentDir: string, custom?: string): string {
  const target = resolveDefaultWorkspace(agentDir, custom);
  mkdirSync(target, { recursive: true });
  return target;
}

/** lastWorkspace 规范化：非空 string → trim；否则 undefined。 */
export function normalizeLastWorkspace(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function defaultIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 启动首次工作区解析（workspace-first 回退链，**按存在性逐项校验**）：
 * lastWorkspace → agentWorkspaces[currentAgentId]（迁移期）→ legacy settings.workspace
 * → 默认工作区。前三级只接受真实存在的目录；最后一级（默认工作区）允许不存在，
 * 由调用方 ensureDefaultWorkspaceDir 幂等创建。这样 lastWorkspace 失效时不会跳过
 * 仍有效的 agentWorkspaces 条目，也不会把 UI 卡在一个已删除的旧目录上。
 */
export function resolveStartupWorkspace(
  input: {
    lastWorkspace?: string;
    agentWorkspaces?: Record<string, string>;
    agentId: string;
    legacyWorkspace?: string;
    defaultWorkspace?: string;
    /** 需要跳过的内部保留目录（例如 Personal 总控的 `<agentDir>/personal-home`）。 */
    excludeWorkspaces?: readonly string[];
  },
  isDirectory: (path: string) => boolean = defaultIsDirectory
): string | undefined {
  const excluded = new Set(
    (input.excludeWorkspaces ?? [])
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => resolve(item).toLowerCase())
  );
  const candidates = [
    input.lastWorkspace,
    input.agentWorkspaces?.[input.agentId],
    input.legacyWorkspace
  ];
  for (const candidate of candidates) {
    const trimmed = typeof candidate === "string" ? candidate.trim() : "";
    if (!trimmed) continue;
    const resolved = resolve(trimmed);
    if (excluded.has(resolved.toLowerCase())) continue;
    if (isDirectory(resolved)) return resolved;
  }
  return input.defaultWorkspace ? resolve(input.defaultWorkspace) : undefined;
}

/** @deprecated 兼容旧调用；新代码用 resolveStartupWorkspace（带存在性校验）。 */
export function resolveInitialWorkspace(
  agentWorkspaces: Record<string, string> | undefined,
  agentId: string,
  legacyWorkspace: string | undefined,
  defaultWorkspace: string | undefined
): string | undefined {
  return resolveStartupWorkspace({ agentWorkspaces, agentId, legacyWorkspace, defaultWorkspace });
}

/** 记录某助手最后使用的工作区：resolve 规范化后覆盖写入，其余助手键不动。 */
export function recordAgentWorkspace(map: Record<string, string> | undefined, agentId: string, path: string): Record<string, string> {
  return { ...(map ?? {}), [agentId]: resolve(path) };
}

/**
 * 移除某助手对某工作区的记忆：resolve+lowercase 匹配才删（不匹配/无条目不动）；
 * 删空返回 undefined。其他助手的键永远不受影响。
 */
export function forgetAgentWorkspace(map: Record<string, string> | undefined, agentId: string, removedPath: string): Record<string, string> | undefined {
  if (!map) return undefined;
  const entry = map[agentId];
  if (!entry) return map;
  if (resolve(entry).toLowerCase() !== resolve(removedPath).toLowerCase()) return map;
  const rest = { ...map };
  delete rest[agentId];
  return Object.keys(rest).length > 0 ? rest : undefined;
}

export function defaultSettings(): DesktopSettings {
  return {
    version: 2,
    lastWorkspace: undefined,
    shortcuts: undefined,
    compaction: undefined,
    pastedTextFold: undefined,
    // Codex CLI 接入缺省未配置（`undefined` = 没有这份配置，不落键）；显式列出这个键，
    // 好让 settings-store 的「新增顶层字段必须进脏字段夹具」契约测试盯住它。
    codex: undefined,
    // Antigravity CLI 接入缺省未配置（`undefined` = 不落键）；显式列出键以接入脏字段契约测试。
    antigravity: undefined,
    // Personal Agent 模式缺省未配置（`undefined` = 不落键）；显式列出键以接入脏字段契约测试。
    personal: undefined,
    thinkingLevel: "medium",
    accessMode: "ask",
    providers: [],
    agents: [createDefaultAgent()],
    currentAgentId: DEFAULT_AGENT_ID,
    appearance: defaultAppearance()
  };
}

export function migrateSettings(raw: unknown): { settings: DesktopSettings; legacyApiKey?: string } {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const defaults = defaultSettings();
  const legacyProvider = source.customProvider && typeof source.customProvider === "object"
    ? source.customProvider as Record<string, unknown>
    : undefined;
  const legacyModels = Array.isArray(legacyProvider?.models)
    ? legacyProvider.models.map((model) => ({
      id: String((model as Record<string, unknown>)?.id || ""),
      name: String((model as Record<string, unknown>)?.name || "")
    })).filter((model) => model.id)
    : [];
  const legacyProviderId = String(legacyProvider?.id || CUSTOM_PROVIDER_ID);
  const providers = Array.isArray(source.providers)
    ? source.providers.map((provider) => normalizeProvider(provider as Partial<ProviderSettings>))
    : legacyProvider?.baseUrl
      ? [normalizeProvider({
        id: legacyProviderId,
        name: String(legacyProvider.name || "自定义 OpenAI 服务"),
        baseUrl: String(legacyProvider.baseUrl),
        models: legacyModels
      })]
      : [];
  const agents = Array.isArray(source.agents)
    ? source.agents.map((agent) => normalizeAgent(agent as Partial<AgentProfile>))
    : [createDefaultAgent()];
  const normalizedAgents = agents.some((agent) => agent.id === DEFAULT_AGENT_ID) ? agents : [createDefaultAgent(), ...agents];
  const currentAgentId = normalizedAgents.some((agent) => agent.id === String(source.currentAgentId))
    ? String(source.currentAgentId)
    : normalizedAgents[0]!.id;
  const appearanceSource = source.appearance && typeof source.appearance === "object" ? source.appearance as Record<string, unknown> : {};
  const theme = appearanceSource.theme === "light" || appearanceSource.theme === "dark" ? appearanceSource.theme : "system";
  const themePreset = THEME_PRESET_IDS.includes(String(appearanceSource.themePreset) as ThemePresetId)
    ? appearanceSource.themePreset as ThemePresetId
    : defaults.appearance.themePreset;
  const customCss = typeof appearanceSource.customCss === "string" ? appearanceSource.customCss : defaults.appearance.customCss;
  const customCssAssets = normalizeThemeAssets(appearanceSource.customCssAssets);
  const customThemes = normalizeCustomThemes(appearanceSource.customThemes);
  // 编辑来源主题 id（2026-12-05）：资产作用域靠它跟着主题 id 走（见 protocol 的字段注释）。
  // 只认「确实还在主题库里」的 id——normalizeCustomThemes 会给重复 id 加后缀，悬空 id 一律丢弃，
  // 让 activeThemeScope 落回「CSS 文本等值」判定。
  const customCssThemeId = typeof appearanceSource.customCssThemeId === "string"
    && customThemes.some((theme) => theme.id === appearanceSource.customCssThemeId)
    ? appearanceSource.customCssThemeId
    : undefined;
  const wallpaperOpacity = normalizeWallpaperOpacity(appearanceSource.wallpaperOpacity)
    ?? normalizeWallpaperOpacity(appearanceSource.themeOverrides);
  // 气泡 / 面板透明度与壁纸透明度同款纪律（2026-12-05）：这两个字段由外观页滑块写入
  // （`AppearanceSettings.tsx`），曾因这里漏读而「重启即丢 + 下一次任意设置写入把它们
  // 从磁盘一并抹掉」，且全程零报错。migrateSettings 是唯一读入口，必须逐字段读回。
  const bubbleOpacity = normalizeOpacityOverrides(appearanceSource.bubbleOpacity);
  const panelOpacity = normalizeOpacityOverrides(appearanceSource.panelOpacity);
  const tune = normalizeInterfaceTuning(appearanceSource.tune);
  // 毛玻璃档位必须原样读回：migrateSettings 是唯一读入口，漏读一个字段 = 下一次
  // 任何设置写入（persistSettings 整包写回）就把它从磁盘抹掉（同 pinnedSessionPaths 纪律）。
  const blur = normalizeAppearanceBlur(appearanceSource.blur);
  const thinkingLevel = ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(String(source.thinkingLevel))
    ? source.thinkingLevel as ThinkingLevel
    : "medium";
  const accessMode = normalizeAccessMode(source.accessMode);
  const agentWorkspaces = normalizeAgentWorkspaces(source.agentWorkspaces);
  const lastWorkspace = normalizeLastWorkspace(source.lastWorkspace);
  const defaultWorkspace = typeof source.defaultWorkspace === "string" && source.defaultWorkspace.trim() ? source.defaultWorkspace.trim() : undefined;
  // 置顶路径必须原样读回：migrateSettings 是**唯一**的读入口，这里漏掉一个字段
  // 等于该字段「磁盘上有、内存里没有」——而 persistSettings 会把整个内存副本
  // 写回文件，于是下一次任何设置写入（session.new/agent.select/workspace.open…）
  // 就把它从磁盘一并抹掉（置顶状态重启即丢，且不可恢复）。
  const pinnedSessionPaths = normalizePinnedSessionPaths(source.pinnedSessionPaths);
  // 归档集合同款纪律（见下条注释）：漏读一个字段 = 下一次任何设置写入把它从
  // 磁盘一并抹掉，用户看不到任何报错，只发现“归档的会话又回来了”。
  const archivedSessionPaths = normalizeArchivedSessionPaths(source.archivedSessionPaths);
  const settings: DesktopSettings = {
    version: 2,
    workspace: typeof source.workspace === "string" ? source.workspace : undefined,
    ...(agentWorkspaces ? { agentWorkspaces } : {}),
    ...(lastWorkspace ? { lastWorkspace } : {}),
    ...(defaultWorkspace ? { defaultWorkspace } : {}),
    model: normalizeDefaultModel(source.model),
    thinkingLevel,
    accessMode,
    providers,
    agents: normalizedAgents,
    currentAgentId,
    shortcuts: normalizeShortcuts(source.shortcuts),
    compaction: normalizeCompactionSettings(source.compaction),
    pastedTextFold: normalizePastedTextFoldSettings(source.pastedTextFold),
    appearance: { theme, themePreset, customCss, ...(Object.keys(customCssAssets).length > 0 ? { customCssAssets } : {}), customThemes, ...(customCssThemeId ? { customCssThemeId } : {}), ...(wallpaperOpacity ? { wallpaperOpacity } : {}), ...(bubbleOpacity ? { bubbleOpacity } : {}), ...(panelOpacity ? { panelOpacity } : {}), ...(tune ? { tune } : {}), ...(blur ? { blur } : {}), motion: appearanceSource.motion !== false, showThinking: appearanceSource.showThinking !== false, showGalleryWall: appearanceSource.showGalleryWall !== false },
    vision: normalizeVision(source.vision),
    memory: normalizeMemory(source.memory),
    hooks: normalizeHooks(source.hooks),
    browser: normalizeBrowser(source.browser),
    computer: normalizeComputer(source.computer),
    checkpoint: normalizeCheckpoint(source.checkpoint),
    ssh: normalizeSsh(source.ssh),
    jev: normalizeJev(source.jev),
    // Codex CLI 接入（`codex.settings.save` 是唯一写入口）：migrateSettings 是唯一读入口，
    // 漏读 = 下一次任意设置写入把它从磁盘抹掉（同 pinnedSessionPaths / ssh / jev 的纪律）。
    codex: normalizeCodexCliSettings(source.codex),
    // Antigravity CLI 接入（`antigravity.settings.save` 是唯一写入口）：migrateSettings 是唯一读入口。
    antigravity: normalizeAntigravityCliSettings(source.antigravity),
    intranetStore: normalizeIntranetStore(source.intranetStore),
    galleryMarket: normalizeGalleryMarket(source.galleryMarket),
    themeMarket: normalizeThemeMarket(source.themeMarket),
    intranetUpdate: normalizeIntranetUpdate(source.intranetUpdate),
    im: normalizeIm(source.im),
    personal: normalizePersonalSettings(source.personal),
    remote: normalizeRemoteSettings(source.remote),
    ...(pinnedSessionPaths ? { pinnedSessionPaths } : {}),
    ...(archivedSessionPaths ? { archivedSessionPaths } : {})
  };
  const legacyApiKey = typeof source.customProviderApiKey === "string" ? source.customProviderApiKey : undefined;
  return { settings, legacyApiKey };
}
