export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type AccessMode = "read-only" | "ask" | "workspace" | "full";

/**
 * 思考等级映射：pi 档位 → 发给上游的取值，`null` = 该档位不被支持。
 *
 * 缺键 = 未声明：`xhigh`/`max` 未声明即不可用，其余档位默认可用（口径同 Pi 的
 * `getSupportedThinkingLevels`），所以「只声明 xhigh」不等于「只支持 xhigh」。
 */
export type ThinkingLevelMap = Partial<Record<ThinkingLevel, string | null>>;

import type { CompactionMode, CompactionSettings, EffectiveCompactionSettings } from "./compaction.js";
export type { CompactionMode, CompactionSettings, EffectiveCompactionSettings } from "./compaction.js";
import type { EffectivePastedTextFoldSettings, PastedTextFoldSettings } from "./pasted-text.js";
export type { EffectivePastedTextFoldSettings, PastedTextFoldSettings } from "./pasted-text.js";
import type { MemoryEntry, MemoryKind, MemoryLibrary, MemoryScope, MemorySnapshot, MemoryStatus } from "./memory.js";
export type { MemoryEntry, MemoryKind, MemoryLibrary, MemoryScope, MemorySnapshot, MemorySnapshotEntry, MemoryStatus } from "./memory.js";
import type { CodexCliSettings, CodexConnectionState, CodexConnectionTestResult } from "./codex.js";
export type { CodexCliSettings, CodexConnectionState, CodexConnectionTestResult, CodexAuthStatus } from "./codex.js";
import type { RemoteBridgeSettings, RemoteBridgeStatus, RemoteClientInfo } from "./remote.js";
export type { RemoteBridgeSettings, RemoteBridgeStatus, RemoteClientInfo } from "./remote.js";
import type { AntigravityCliSettings, AntigravityConnectionState, AntigravityConnectionTestResult } from "./antigravity.js";
export type { AntigravityCliSettings, AntigravityConnectionState, AntigravityConnectionTestResult } from "./antigravity.js";
import type { MemoryHealth } from "./memory-health.js";
export type { MemoryDuplicateGroup, MemoryHealth, MemoryHealthIssue, MemoryHealthIssueKind } from "./memory-health.js";
import type { ThemeImportOutcome } from "./theme-assets.js";
import type { SshTriageCommand, SshTriageCommandResult } from "./ssh-triage.js";
import type { SshBatchCommand, SshBatchCommandResult, SshBatchDetail, SshBatchSummary } from "./ssh-batch.js";
import type { BrowserViewportConfig, BrowserViewportPresetId, BrowserViewportState } from "./browser-viewport.js";
export type { BrowserViewportConfig, BrowserViewportPresetId, BrowserViewportState } from "./browser-viewport.js";
import type { SkillStoreIntranetSettings, SkillStoreQuery, SkillStoreResult, SkillStoreScope, SkillStoreSource } from "./skill-store.js";
export type { SkillStoreCategory, SkillStoreCommand, SkillStoreDetail, SkillStoreDiffFile, SkillStoreFile, SkillStoreInstallOutcome, SkillStoreInstallSummary, SkillStoreIntranetSettings, SkillStoreQuery, SkillStoreResult, SkillStoreScope, SkillStoreSkill, SkillStoreSort, SkillStoreSource, SkillStoreUninstallOutcome, SkillStoreUpdateItem, SkillStoreVersion, SkillStoreVersionDiff } from "./skill-store.js";
import type { IntranetUpdateCommand, IntranetUpdateNotice, IntranetUpdateSettings, IntranetUpdateState, RuntimePackRuntimeBridge } from "./intranet-update.js";
export type { AppUpdateStatus, IntranetUpdateCommand, IntranetUpdateNotice, IntranetUpdateSettings, IntranetUpdateState, PkgStoreItem, PkgStoreListResponse, RuntimeEnvironmentStatus, RuntimePackComponentSpec, RuntimePackManifest, RuntimePackRuntimeBridge, RuntimePackSourceKind, RuntimePackTransferStatus, RuntimeToolProbe, RuntimeToolSource } from "./intranet-update.js";
export type {
  SshTriageBatchDetail,
  SshTriageBatchStatus,
  SshTriageBatchSummary,
  SshTriageCommand,
  SshTriageCommandResult,
  SshTriageCard,
  SshTriageCardDirectory,
  SshTriageCardSummary,
  SshTriageCardView,
  SshTriageCheckKind,
  SshTriageCheckRequest,
  SshTriageCheckResult,
  SshTriageCheckStatus,
  SshTriageFailure,
  SshTriageHostDetail,
  SshTriageHostSnapshot,
  SshTriageHostStatus,
  SshTriageHostSummaryRow
} from "./ssh-triage.js";
export type {
  SshBatchCommand,
  SshBatchCommandResult,
  SshBatchDetail,
  SshBatchFailure,
  SshBatchHostRow,
  SshBatchHostStatus,
  SshBatchOutputGroup,
  SshBatchSource,
  SshBatchStatus,
  SshBatchSummary,
  SshBatchTotals
} from "./ssh-batch.js";
export {
  SSH_BATCH_COMMAND_LIMIT_CHARS,
  SSH_BATCH_DEFAULT_CONCURRENCY,
  SSH_BATCH_DEFAULT_TIMEOUT_MS,
  SSH_BATCH_FAILURE_LABELS,
  SSH_BATCH_GLOBAL_CONCURRENCY,
  SSH_BATCH_HOST_STATUS_LABELS,
  SSH_BATCH_KEEP_BATCHES,
  SSH_BATCH_MAX_CONCURRENCY,
  SSH_BATCH_MAX_HOSTS,
  SSH_BATCH_MAX_TIMEOUT_MS,
  SSH_BATCH_MIN_TIMEOUT_MS,
  SSH_BATCH_OUTPUT_LIMIT_CHARS,
  SSH_BATCH_PREVIEW_LIMIT_CHARS,
  SSH_BATCH_SOURCE_LABELS,
  SSH_BATCH_STATUS_LABELS,
  batchHostSortRank,
  batchOutputPreview,
  batchTotals,
  clampBatchConcurrency,
  clampBatchTimeout,
  describeBatchHostRow,
  groupBatchHostRows,
  sortBatchHostRows,
  detectDangerousCommands,
  validateBatchCommand
} from "./ssh-batch.js";
export {
  SSH_TRIAGE_BATCH_STATUS_LABELS,
  SSH_TRIAGE_CARD_LIMITS,
  SSH_TRIAGE_CHECK_KINDS,
  SSH_TRIAGE_CHECK_KIND_LABELS,
  SSH_TRIAGE_CHECK_STATUS_LABELS,
  SSH_TRIAGE_FAILURE_LABELS,
  SSH_TRIAGE_HOST_CONCURRENCY,
  SSH_TRIAGE_HOST_STATUS_LABELS,
  SSH_TRIAGE_KEEP_BATCHES,
  SSH_TRIAGE_LOG_LIMIT_CHARS,
  SSH_TRIAGE_MAX_HOSTS,
  SSH_TRIAGE_MAX_TOTAL_BYTES,
  SSH_TRIAGE_TITLE_LIMIT,
  describeSshTriageCheck,
  sshEndpointKey,
  validateSshTriageCheck
} from "./ssh-triage.js";

/** 模型请求的 API 模式：OpenAI 兼容 chat completions，或较新的 Responses（/v1/responses）。 */
export type ProviderApiMode = "openai-completions" | "openai-responses";

/** powershell 为 opt-in 工具：存量 Agent 配置缺键时默认关闭（见 settings.ts defaultToolEnabled）。 */
export type BuiltinToolName = "read" | "bash" | "powershell" | "edit" | "write" | "grep" | "find" | "ls";

export interface ModelOption {
  provider: string;
  id: string;
  name: string;
  configured: boolean;
  input: ("text" | "image")[];
  imageInput: boolean;
  /** 目录元数据（含用户修正后的生效值）。 */
  contextWindow?: number;
  maxTokens?: number;
  /** 该模型是否声明支持推理（目录原值）；缺省 = 未知，按支持处理。 */
  reasoning?: boolean;
  /** 思考等级映射（用户声明优先，否则目录声明）；缺省 = 未声明，按 Pi 缺省口径推导。 */
  thinkingLevelMap?: ThinkingLevelMap;
  /** 目录条目的启用状态（settings.providers 的勾选结果）；缺省视为启用。目录必须包含被禁用的模型（设置页要还原勾选），选择器类消费方自行过滤 enabled !== false。 */
  enabled?: boolean;
  /**
   * 所属服务的启用状态：内置服务（custom:false）缺省**关闭**，只有设置页显式勾选
   * 「启用此服务」才为 true；自定义服务恒为启用（缺省 true）。
   *
   * 目录必须保留被停用服务的模型（设置页要还原勾选与开关），因此与 `enabled` 同构：
   * 选择器类消费方统一过滤 `providerEnabled !== false`，关闭的服务整组不出现。
   */
  providerEnabled?: boolean;
  /** 模型当前生效的 API 模式（目录定义优先，settings 覆盖优先于目录）；仅用于设置页展示，且只携带 OpenAI 兼容两档值。 */
  api?: ProviderApiMode;
}

export interface ProviderModelSettings {
  id: string;
  name: string;
  imageInput?: boolean;
  /** 用户手动修正的最大上下文窗口（tokens）；缺省回退到目录/模板值。 */
  contextWindow?: number;
  /** 用户手动修正的最大输出 token；缺省回退到目录/模板值。 */
  maxTokens?: number;
  /** 模型级 API 模式覆盖；缺省 = 跟随服务商默认（自定义）或目录定义（内置）。 */
  api?: ProviderApiMode;
  /**
   * 用户手动声明的思考等级支持范围（缺省 = 跟随目录/自定义注册模板）。
   *
   * 为什么需要它：上游 /models 接口不描述推理能力，Pi 与 PiDesktop 对
   * reasoning 模型一律注册成「支持 off…high」，于是「很高/最高」在中转站模型上
   * 永远选不到——而这类模型（如 qwen3.8-27b）恰恰只认 `xhigh`。
   */
  thinkingLevelMap?: ThinkingLevelMap;
  /** Whether this model is shown in the composer model switcher. */
  enabled?: boolean;
  /**
   * `true` marks a hand-added model entry（设置页「手动添加」或空列表时手填的
   * 模型 ID）：上游 /models 刷新不会丢弃它（mergeProviderModels 保留），内置
   * 服务商还据此把它克隆进 models-store 覆盖层（否则目录里没有这个模型，
   * 会话无法使用）。缺省 = 目录/拉取来源的普通条目。
   */
  manual?: boolean;
}

export interface ProviderSettings {
  id: string;
  name: string;
  /**
   * 接口地址。自定义服务商必填；内置服务商（custom:false）可选携带 = 覆盖目录
   * 默认地址（空/缺省 = 跟随目录）。
   */
  baseUrl: string;
  models: ProviderModelSettings[];
  keyConfigured?: boolean;
  /**
   * 服务商级 API 模式覆盖。自定义服务商缺省按 openai-completions 解析保持现状；
   * 内置服务商（custom:false）可选携带 = 整组覆盖目录 API 模式。
   */
  api?: ProviderApiMode;
  /**
   * `false` marks a built-in provider entry that only records per-model
   * visibility (optional baseUrl/api overrides). Absent/true means an
   * OpenAI-compatible custom provider entry.
   */
  custom?: boolean;
  /**
   * 服务启用开关（2026-12-09）。只对**内置服务**（`custom: false`）有意义：
   * **缺省 = 关闭**，关闭时该服务分组在所有模型选择入口都不出现、不可选，即使其
   * 内部模型被勾选。显式 `true` 才启用。自定义服务商恒启用，本字段对它不落键。
   */
  enabled?: boolean;
}

export interface ProviderOption {
  id: string;
  name: string;
  configured: boolean;
  authSource?: string;
  custom?: boolean;
  /**
   * 该服务商是否支持「手动添加模型」。自定义服务商恒支持（模型表就是设置
   * 条目）；内置服务商只有 PiDesktop 直连管理 models-store 覆盖层的渠道
   * （BUILTIN_MODELS_ENDPOINTS）支持——远程目录渠道（radius 等）的覆盖键由
   * SDK 管理，写入会破坏其 etag/lastModified 门控。缺省 = 不支持。
   */
  manualModels?: boolean;
  /**
   * 服务是否已启用（与 ProviderSettings.enabled 同源）。内置服务**缺省关闭**，
   * 自定义服务恒为 true；设置页左栏据此显示「已停用」徽标。
   */
  enabled?: boolean;
}

export interface CustomProviderSettings {
  id?: string;
  name: string;
  baseUrl: string;
  modelId: string;
  modelName?: string;
  models?: ProviderModelSettings[];
}

export type CustomProviderModel = ProviderModelSettings;

/** Div 气泡模式三档：off 不注入提示词；auto 按场景酌情使用；always 所有回复强制气泡。 */
export type DivBubbleMode = "off" | "auto" | "always";

/**
 * 界面主题调色板快照（渲染端从计算样式读出的实际值，不是主题声明的原值）。
 *
 * 事实来源只有一个：渲染端的 `documentElement`。utility 进程既不知道 OS 深浅、也
 * 不知道自定义主题改过哪些 token，所以由渲染端算好、经 `ui.themeContext` 命令推给
 * utility，最终只用于给模型补一句「当前界面是什么主题」（见 div-prompt 的
 * buildUiThemeContextBlock）。没有任何一处把它当配置读写。
 */
export interface UiThemePalette {
  surface: string;
  surfaceRaised: string;
  text: string;
  textMuted: string;
  border: string;
  accent: string;
  accentSoft: string;
  codeSurface: string;
  codeText: string;
}

/** Div 气泡配色需要的界面事实：明暗模式、聊天区背后是不是壁纸、当前色板。 */
export interface UiThemeContext {
  mode: "light" | "dark";
  /** 聊天区背后是壁纸图片（卡片底色必须近乎不透明，否则文字压在图上）。 */
  wallpaper: boolean;
  /** 读不到的 token 直接缺省，不编造（Partial）。 */
  palette: Partial<UiThemePalette>;
}

/** 子智能体作用域：bundled=随安装包分发的内置定义（只读，只有执行模型可改）；global=用户级（所有工作区可见）；group=分组级（同组工作区共享）；project=项目级（仅绑定工作区生效）。 */
export type SubagentScope = "bundled" | "global" | "group" | "project";

/** 自定义子智能体定义：delegate_agent 委派时可按名称引用，覆盖固定的 role 枚举。 */
export interface SubagentDefinition {
  id: string;
  name: string;
  description: string;
  /** 列表/卡片上显示的颜色标记（一组预设色之一的 key，如 "amber"）。 */
  color?: string;
  /** 委派时使用的模型；缺省继承主会话当前模型。 */
  model?: { provider: string; id: string };
  /**
   * 子代理的思考等级；缺省继承主会话当前档位。
   *
   * `off` 是**显式档位**（子代理不思考、省 token），与「缺省继承」是两回事——
   * 所以这里用 undefined 表达继承，不能用 off 兼任。子模型不支持所请求档位时
   * 由 Pi 的 `clampThinkingLevel` 自动降级（与主会话同口径）。
   */
  thinkingLevel?: ThinkingLevel;
  systemPrompt: string;
  /** 可用工具集："inherit" = 继承父会话已启用的内置工具；否则按启停数组精确控制。 */
  tools: Record<BuiltinToolName, boolean> | "inherit";
  /**
   * 浏览器自动化能力（browser_* 工具族）：开启后子代理可在实施过程中操作
   * 内置浏览器（打开 localhost 验证页面、点击调试、截图对比）。与主会话共享
   * 同一浏览器实例与串行锁；导航等 browse 风险操作仍走父会话同一道权限门，
   * 总闸 settings.browser.enabled 在每次调用内实时生效。缺省关闭。
   *
   * 独立于 `tools` 表的原因：tools 的键是 Pi 原生工具名（与 AgentProfile.tools
   * 同源），而 browser_* 是 customTools 能力，语义与归一化路径都不同。
   */
  browserTools?: boolean;
  scope: SubagentScope;
  /**
   * 运行后端：缺省 = Pi 内置子会话；`"codex"` = 本机 Codex CLI（app-server）；
   * `"antigravity"` = 本机 Antigravity CLI（`agy acp`）。
   * 仅作用于该子智能体被 `delegate_agent` 或 `team_spawn` 选中时的默认执行路由；
   * 实际执行仍受对应外部 CLI 设置的总开关与访问上限约束。
   */
  backend?: "pi" | "codex" | "antigravity";
  /** 是否注入工作区 AGENTS.md 作为子代理系统提示的一部分。 */
  injectAgentsMd?: boolean;
  builtin?: boolean;
}

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  /** 可选角色自定义头像（data:image/...;base64,...，缺省在聊天与设置中显示角色名首字）。 */
  avatar?: string;
  systemPrompt: string;
  divMode: DivBubbleMode;
  defaultModel?: { provider: string; id: string };
  defaultThinkingLevel: ThinkingLevel;
  tools: Record<BuiltinToolName, boolean>;
  /** Agent-owned Skill enablement layered over Pi's discovered defaults. */
  skillOverrides?: Record<string, boolean>;
  /**
   * 角色级能力工具开关（与 skillOverrides 同构的 overlay）：合法键为 "browser"、
   * "ssh"、"mcp:<serverName>"。缺省（无字段/无键）= 启用，false = 该角色禁用；
   * 存量角色升级后行为零变化（读写两端都走 `normalizeToolOverrides` 白名单）。
   * 子代理与团队成员会话不带这些工具族（child session 无 customTools 注入），
   * 本字段对委派/团队执行链路无影响。
   */
  toolOverrides?: Record<string, boolean>;
  archived?: boolean;
}

export const THEME_PRESET_IDS = ["default"] as const;
export type ThemePresetId = typeof THEME_PRESET_IDS[number];

/**
 * 主题资产的内联形态（相对路径 → data URL）。
 *
 * 2026-09-26 起**只是迁移残留的兼容字段**：新数据一律落成磁盘文件
 * （`<agentDir>/pidesktop-themes/<scope>/`，由 `src/shared/theme-assets.ts` 改写 CSS
 * 里的相对 `url()`），只有「超过体积上限 / 写盘失败」的旧资产会继续以 base64
 * 留在配置文件里（不静默丢数据）。渲染端不再消费它。
 */
export type ThemeAssetMap = Record<string, string>;

export interface CustomThemeDefinition {
  id: string;
  name: string;
  css: string;
  /**
   * 迁移残留的内联资产（仅超限/失败时存在，见 ThemeAssetMap）。正常情况下主题的
   * 资产就在 `<agentDir>/pidesktop-themes/<id>/` 目录里，不进设置 JSON。
   */
  assets?: ThemeAssetMap;
  /** 主题商店关联信息（从主题商店安装或发布后写入，用于版本比对、升级与续发新版）。 */
  market?: CustomThemeMarketMeta;
}

export type ThemeMode = "light" | "dark";

/**
 * Per-mode user preference for the wallpaper opacity slider. Themes own every
 * color token; the only renderer-side override left is this slider value.
 */
export interface WallpaperOpacityOverrides {
  light?: number;
  dark?: number;
}

/**
 * Per-mode user preference for the chat-bubble translucency slider (widget /
 * bubble-mode only): the wallpaper-mode alpha for message bubbles and their
 * inner fills, 0-1. Undefined means the application default (0.8) applies.
 */
export interface BubbleOpacityOverrides {
  light?: number;
  dark?: number;
}

/**
 * Per-mode user preference for the sidebar/topbar/right-panel/composer
 * translucency slider (wallpaper mode only): how much of the theme's
 * --panel-bg survives the color-mix blend, 0-1. Undefined (or 1) keeps the
 * theme's panel background as-is.
 */
export interface PanelOpacityOverrides {
  light?: number;
  dark?: number;
}

/**
 * 运行时界面微调（主题之上的可选覆盖层）。缺省 undefined = 跟随主题/默认视觉。
 * density 控制侧栏列表行高与主控件高度；radius 控制控件/容器圆角。
 * 默认值等于当前视觉现状，主题可忽略或覆盖对应 token。
 */
export interface InterfaceTuning {
  density?: "compact" | "comfortable" | "relaxed";
  radius?: "square" | "small" | "medium" | "round";
  chatStyle?: "editorial" | "bubble";
}

/**
 * 毛玻璃（`backdrop-filter`）档位。缺省 = `auto`：检测到软件渲染（虚拟机 / RDP /
 * Microsoft Basic Render Driver / SwiftShader / llvmpipe）时自动关闭，其余情况开启；
 * `on` / `off` 为用户强制。
 *
 * 为什么需要它（2026-11-11 实测定量）：无硬件加速时 `backdrop-filter` 每帧都要
 * 重算整屏模糊——带壁纸主题下设置页滚动 60fps → **12fps**、打开设置页 460ms → 640ms；
 * 关掉后回到 52~57fps。用户的 8C16G 2.6GHz 内网虚拟机正属此类。
 */
export type AppearanceBlurMode = "auto" | "on" | "off";

export interface AppearanceSettings {
  theme: "system" | "light" | "dark";
  themePreset: ThemePresetId;
  customCss: string;
  /** 运行时界面微调（密度/圆角），缺省时保持主题默认。 */
  tune?: InterfaceTuning;
  /** 内联资产（迁移残留，见 ThemeAssetMap：正常情况资产在磁盘目录里）。 */
  customCssAssets?: ThemeAssetMap;
  customThemes: CustomThemeDefinition[];
  /**
   * 当前 `customCss` 是从哪条已保存主题**改出来**的（主题 id）。
   *
   * 资产的存放目录按「主题 id」走，而主题 id 只能由 CSS 文本等值反推——一旦用户在
   * 文本域里改了已保存主题的一个字符，等值就断了，资产作用域会掉回草稿槽 `current/`，
   * 壁纸与字体随即 404（2026-12-05 修复）。显式记下编辑来源，作用域才能跟着 id 走。
   * 缺省 = 当前 CSS 不是从某条主题改出来的（全新导入的草稿 / 内置主题）。
   */
  customCssThemeId?: string;
  wallpaperOpacity?: WallpaperOpacityOverrides;
  bubbleOpacity?: BubbleOpacityOverrides;
  panelOpacity?: PanelOpacityOverrides;
  /** 界面动效总开关：false = 关停全部过渡/弹出动画（styles.css 的
   *  html[data-ui-motion="off"] 关停块）；缺省/true = 开启。系统
   *  prefers-reduced-motion 时无论该值如何都会关停。 */
  motion?: boolean;
  /** 毛玻璃档位：缺省 `auto`（软件渲染时自动关闭，见 AppearanceBlurMode）。
   *  关闭后 styles.css 的 `html[data-ui-blur="off"]` 块停用全站 backdrop-filter。 */
  blur?: AppearanceBlurMode;
  showThinking: boolean;
  /** 空态首页（新话题的空白主区域）是否展示作品墙：缺省/true = 展示（与这个
   *  开关存在之前的行为一致），false = 退回默认空态「今天想开发什么？」。
   *  只管空白首页那面墙——顶栏下拉的「打开作品墙」入口不受影响。 */
  showGalleryWall: boolean;
}

/**
 * Vision fallback configuration: images attached for a text-only conversation
 * model are recognized by one of the already-configured provider models
 * (picked from the fetched model catalog, must support image input).
 */
export interface VisionSettings {
  enabled: boolean;
  provider: string;
  model: string;
  /** Optional custom recognition prompt; falls back to the built-in default. */
  prompt?: string;
}

/** 内置无感自动记忆整理配置（L1 零 Token 确定性巡检 + L2 按需 AI 语义精整）。 */
export interface MemoryAutoOrganizeSettings {
  /** 是否开启后台空闲自动整理（默认开启；显式 false 时彻底关闭并零定时器）。 */
  enabled: boolean;
  /** 是否允许 L2 按需 AI 语义精整（清理代码实现细节、合并重叠、处理失效锚点；默认随 enabled 开启）。 */
  llmEnabled?: boolean;
  /** 可选指定 L2 整理专用模型（推荐便宜/轻量模型）；缺省跟随当前默认模型。 */
  model?: { provider: string; id: string };
  /** 单库两次 L2 整理的最小冷却小时数（默认 24，范围 1–168）。 */
  cooldownHours?: number;
}

/** 长期记忆总开关与自治配置：字段缺省视为启用（消费方用 `!== false` 判断）。 */
export interface MemorySettings {
  enabled: boolean;
  /** 是否允许 AI 使用 history_search / history_read 查询历史对话（默认开启；显式 false 摘除工具）。 */
  historySearchEnabled?: boolean;
  /** 内置无感自动记忆整理（覆盖全部项目库、分组库与助手库）。 */
  autoOrganize?: MemoryAutoOrganizeSettings;
}

/**
 * 钩子系统总开关：关闭后所有事件不触发任何动作（规则保留在配置文件中）。
 * 与 memory 同款语义：字段缺省视为启用，消费方用 `settings.hooks?.enabled !== false` 判断。
 */
export interface HooksSettings {
  enabled: boolean;
}

/**
 * 单条 IM 通道配置（2026-11-12 飞书长连接 P1；同日增加自定义通道）。
 *
 * 两种 kind：
 * - `feishu`：官方通道，长连接对接飞书开放平台；
 * - `custom`：自定义通道，本机起一个小 HTTP 服务，任何脚本按
 *   `docs/im-channel-protocol.md` 的规则把消息投进来、再把答案取走。
 *
 * 明文密钥 **不在这里**：飞书的 App Secret / 自定义通道的接入 Token 只进
 * `<userData>/credentials.json`（safeStorage），settings.json 只留
 * `appSecretConfigured` 标记。字段级净化在 `shared/im.ts` 的 `normalizeImChannel`
 * （主进程 normalizeIm 与渲染端草稿校验共用同一份口径）。
 */
export type ImChannelKind = "feishu" | "custom";

/** 自定义通道能监听的地址。只本机是安全默认；0.0.0.0 需要用户显式选择。 */
export type ImCustomHost = "127.0.0.1" | "0.0.0.0";

export interface ImChannelConfig {
  /** 通道实例 id（官方通道是 `feishu`；自定义通道用户自己起名，如 `dingtalk`）。 */
  id: string;
  /** `feishu` = 官方通道（飞书长连接）；`custom` = 自定义通道（本机 HTTP）。 */
  kind: ImChannelKind;
  enabled: boolean;
  label?: string;
  /** 飞书：App ID（自定义通道留空）。 */
  appId: string;
  /** 密钥是否已保存：飞书是 App Secret，自定义通道是接入 Token（同一存储通道）。 */
  appSecretConfigured?: boolean;
  /** 飞书：开放平台域名，缺省 open.feishu.cn（Lark 用 open.larksuite.com）。 */
  domain?: string;
  /** 自定义通道：监听地址，缺省 127.0.0.1（只本机）。 */
  host?: ImCustomHost;
  /** 自定义通道：监听端口；缺省或 0 = 每次启动随机（实际端口看通道状态里的 endpoint）。 */
  port?: number;
  /**
   * 自定义通道：true = **不校验白名单**，接受任意 peerId（鉴权由上游脚本负责）。
   * 缺省 false，只对 `kind:"custom"` 生效——飞书是公网平台，open_id 仍受控
   * （`normalizeImChannel` 在飞书分支直接丢弃该字段）。
   */
  allowAny?: boolean;
  /** 白名单：飞书是 open_id（ou_…），自定义通道是脚本给的 peerId；空列表 = 不服务任何消息。 */
  allowFrom: string[];
  /** IM 会话的默认权限：缺省 workspace（写工作区自动放行，bash/ssh/浏览器逐次确认）。 */
  accessMode: AccessMode;
  /** 缺省用 defaultWorkspace / lastWorkspace。 */
  workspace?: string;
  /** 缺省用 currentAgentId。两个通道详情面板都有下拉（`im-feishu-agent` / `im-custom-agent`），保存时必须原样回传，否则会被清掉。 */
  agentId?: string;
  /** 审批超时（毫秒），缺省 600000；超时自动拒绝。 */
  approvalTimeoutMs?: number;
  /** 缺省 true：收到消息先回一条「已收到」。 */
  ack?: boolean;
  /** 飞书群聊总开关（默认 OFF）：开启后仍要求命中 allowGroups 且 @机器人，且强制只读隔离。 */
  groupEnabled?: boolean;
  /** 飞书群聊白名单（群 chat_id，如 oc_…）；空列表 = 拒绝全部群聊（默认拒绝优先）。 */
  allowGroups?: string[];
}

/** IM 通道总配置（`settings.im`）；总闸缺省关闭，未配置的安装不建任何连接。 */
export interface ImSettings {
  enabled: boolean;
  channels: ImChannelConfig[];
}

/** IM 通道连接状态机（主进程 → 渲染端徽标）。 */
export type ImConnectionState = "disabled" | "connecting" | "connected" | "error";

export interface ImChannelStatus {
  channelId: string;
  state: ImConnectionState;
  /** 连接成功时读到的机器人名（测试连接同样返回）；自定义通道留空。 */
  botName?: string;
  /** 自定义通道实际监听的地址（含随机端口时尤其重要）；飞书缺省。 */
  endpoint?: string;
  /** error 状态的人话原因（含平台 code/message）。 */
  message?: string;
  /** 最近一次状态变化时间戳。 */
  updatedAt: number;
  /**
   * 通道诊断（「发了消息没反应」时唯一的判断依据）：
   * - lastFrameAt：最近一次解出任何入站帧（含心跳 pong）⇒ 链路与订阅通到哪一步；
   * - lastEventAt / lastEventSummary：最近一次真正的消息事件（含被白名单拒绝的）；
   * - lastIgnored：最近一次被过滤的原因（群聊/非文本/别的机器人…）；
   * - lastError：最近一次出站失败（发送 API 的 code/message）。
   * 全为缺省 + connected ⇒ 连接是好的，但平台没有投递事件（多半是事件订阅/权限）。
   */
  lastFrameAt?: number;
  lastEventAt?: number;
  lastEventSummary?: string;
  lastIgnored?: string;
  lastError?: string;
  /** Personal 模式开启时的通道角色：primary=主入口 Bot，secondary=多 IM 并行在线通道，suspended=已安全挂起。 */
  personalRole?: "primary" | "secondary" | "suspended";
}

/** 全部通道的当前状态（bootstrap 与 im.status 推送共用）。 */
export interface ImStatus {
  enabled: boolean;
  channels: ImChannelStatus[];
}

/**
 * Personal Agent 模式配置（`settings.personal`）：
 * 切换到该模式后，桌面进入轻前台单总控视图，外部 IM 收敛为唯一入口 Bot，
 * 由个人总控异步向各专业助手与工作区派发任务并回传结果与审批。
 * 由独立命令 `personal.save` 维护（不进 `settings.save` 的 Pick）；
 * `migrateSettings` 必须读回，否则下一次任意设置写入会将其抹掉。
 */
/**
 * Personal Agent 显式项目路由条目（项目别名/关键词 → 工作区 + 默认助手 + 备注/可选权限）。
 * 仅由 `roster_list` 置顶返回，不塞进常驻系统提示词，避免破坏前缀缓存。
 */
export interface PersonalDispatchRoute {
  id: string;
  /** 项目名称（如「PiDesktop」「支付服务」）。 */
  name: string;
  /** 触发别名与关键词（大小写不敏感匹配用户口语简称）。 */
  aliases: string[];
  /** 目标工作区绝对路径。 */
  workspace: string;
  /** 默认派发的专业助手 id（留空则由总控按能力自动匹配）。 */
  agentId?: string;
  /** 项目简介或派单注意事项（可选）。 */
  note?: string;
  /** 该项目可选的专属权限上限（缺省继承总控默认后台权限；派单只能降权不能提权）。 */
  accessMode?: AccessMode;
  /** 是否允许同仓库写任务自动用 Git Worktree 并行隔离（缺省 false）。 */
  worktreeIsolation?: boolean;
}

/** 主动巡检与拟派单策略：off=关闭主动触发；observe=影子演练（先生成建议卡待一键确认）；auto=自动执行（缺省）。 */
export type PersonalProactiveMode = "off" | "observe" | "auto";

/**
 * 多任务后台回报汇聚策略（防多会话错峰结算刷屏）：
 * - digest（缺省）：单任务即时回报；多任务批次等待全部完成统一汇总，期间有新完成项且达间隔时发极简阶段播报；
 * - batch-only：多任务批次仅全部完成后一次性汇总（关闭中途阶段播报）；
 * - immediate：逐条即时回报（总控正忙时仍自动合并 followUp，避免排队踩踏）。
 * 注：待拍板问题（humanQuestion）与退单重路由（handback）始终高优短防抖直通，不受批次等待阻塞。
 */
export type PersonalCallbackPolicy = "digest" | "batch-only" | "immediate";

/** 活跃的多任务派发批次实时摘要（驱动总控主线轻量进度条与一键立即汇总）。 */
export interface PersonalDispatchBatchSummary {
  batchId: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  aborted: number;
  running: number;
  queued: number;
  /** 已完成但尚未向总控主线汇总的条数。 */
  pendingReportCount: number;
  createdAt: number;
}

/** 后台派发助手的结构化交付结果类型。 */
export type PersonalWorkerOutcome = "ready" | "partial" | "blocked" | "dropped" | "handback";

/** 观察模式（observe）下记录的拟派单建议卡，供用户在抽屉一键批准或忽略。 */
export type PermissionRisk = PermissionRequest["risk"];

export interface PersonalPermissionRule {
  id: string;
  /** 归一化工作区路径键（严禁通配 `*`）。 */
  workspaceKey: string;
  workspaceLabel: string;
  toolName: string;
  /** 命令类工具（bash/powershell/ssh_exec）的安全 1–2 词前缀。 */
  commandPrefix?: string;
  risk: PermissionRisk;
  createdAt: number;
}

export interface PersonalObserveProposal {
  id: string;
  name: string;
  prompt: string;
  workspace: string;
  agentId: string;
  agentName?: string;
  accessMode: AccessMode;
  reason?: string;
  source: "cron" | "proactive" | "webhook";
  sourceTaskId?: string;
  /** 可选远端拉取目标（Webhook 触发的审查建议批准时一并带给 worktree 快照）。 */
  gitTarget?: AutomationGitTarget;
  createdAt: number;
}

/** 个人总控运行态（暂停调度 / 未送达回报数 / 观察模式待确认建议 / 活跃批次进度），由 utility 实时推送。 */
export interface PersonalRuntimeStatus {
  /** 后台调度是否已暂停（冻结新排队任务启动，不中断运行中任务）。 */
  paused: boolean;
  /** 连续投递失败等待重试或人工重发的后台回报条数。 */
  failedCallbackCount: number;
  /** 观察模式下待人工确认的拟派单建议列表。 */
  observeProposals: PersonalObserveProposal[];
  /** 正在汇聚或执行中的多任务派发批次实时进度摘要（为空时前端不展示进度条）。 */
  activeBatches?: PersonalDispatchBatchSummary[];
}

/** 单个工作区学习到的常用助手条目（用于 roster_list 与设置页只读展示，不进 settings.json）。 */
export interface PersonalDispatchIntelAgent {
  id: string;
  name: string;
  uses: number;
  /** 0..1 原始成功率；仅在 succ + fail >= 2 时提供。 */
  rate?: number;
  /** rate 缺省时的友好提示标签。 */
  hint?: "workbench" | "low-sample";
  /** 24 小时内连续两次退单/秒取消触发的熔断警告标记。 */
  warn?: "handback";
}

/** 设置页「已学习的派单偏好」只读工作区快照（响应 personal.intel.get / personal.intel.reset）。 */
export interface PersonalDispatchIntelWorkspace {
  workspace: string;
  name: string;
  exists: boolean;
  summary?: string;
  topAgents: PersonalDispatchIntelAgent[];
  hotDirs?: string[];
  recentTasks?: string[];
  notes?: string[];
  activity: number;
}

/** Personal 主动节律配置（全项默认 OFF：未显式开启时零定时器、零 Token 消耗）。 */
export interface PersonalProactiveRhythmSettings {
  /** 是否启用每日早间 1 条 IM 简报推送（默认 false，纯代码探针无变化静默）。 */
  morningBriefingEnabled?: boolean;
  /** 早间简报推送时刻 `HH:mm`（默认 `"08:30"`）。 */
  morningBriefingTime?: string;
  /** 是否启用个人日历待办（calendar_todo）到期前提醒（默认 false）。 */
  todoReminderEnabled?: boolean;
  /** 个人待办提前多少分钟提醒（默认 15，范围 5–120）。 */
  todoReminderLeadMinutes?: number;
  /** 是否启用免打扰时段 Quiet Hours（默认 false，时段内静默拦截非紧急主动推送）。 */
  quietHoursEnabled?: boolean;
  /** 免打扰开始时刻 `HH:mm`（默认 `"22:30"`，支持跨午夜）。 */
  quietHoursStart?: string;
  /** 免打扰结束时刻 `HH:mm`（默认 `"08:00"`）。 */
  quietHoursEnd?: string;
}

/** 个人总控深度自治实验能力（P3.4，全部默认 OFF；关闭时零定时器、零工具注入、零前缀开销）。 */
export interface PersonalAutonomySettings {
  /** 上下文压缩前确定性提炼用户明确偏好并刷盘至个人记忆库（默认 false，零额外模型调用）。 */
  preCompactionFlushEnabled?: boolean;
  /** 空闲期对个人记忆库执行可逆去重软归档整理（默认 false，附带一键撤销快照）。 */
  idleMemoryDreamEnabled?: boolean;
  /** 允许前台总控只读速览个人主目录（Home）与收件箱文本文件（默认 false；关闭时不激活工具、零前缀开销）。 */
  foregroundQuickReadEnabled?: boolean;
}

/** P3.4 深度自治运行态与最近执行回执（推送至设置页，让开关效果可观测、可验证、可撤销）。 */
export interface PersonalAutonomyStatus {
  quickReadActive: boolean;
  quickReadRoots: string[];
  lastFlush?: {
    at: number;
    savedCount: number;
    candidateCount: number;
    titles: string[];
    source: "compact" | "manual";
  };
  lastDream?: {
    at: number;
    scanned: number;
    archivedCount: number;
    source: "idle" | "manual";
  };
  canUndoDream: boolean;
  undoableCount: number;
  lastActionNotice?: { at: number; ok: boolean; text: string };
}

export interface PersonalModeSettings {
  /** 是否开启 Personal Agent 模式。 */
  enabled: boolean;
  /** 总控自定义显示名（如「贾维斯」「个人总控」；缺省取对应角色名或内置「个人总控」）。 */
  name?: string;
  /** 总控自定义头像（data:image/...;base64,...；缺省继承绑定角色头像或显示总控名首字）。 */
  avatar?: string;
  /** 总控副标题 / 身份简介（显示在 Personal 顶栏与配置页）。 */
  tagline?: string;
  /** 总控自定义人设与派单偏好（追加至总控系统提示词末尾，留空使用内置默认规范）。 */
  systemPrompt?: string;
  /** 总控默认模型（缺省跟随绑定角色默认模型或全局默认模型）。 */
  defaultModel?: { provider: string; id: string };
  /** 总控默认思考等级（缺省沿用内置 medium 或绑定角色默认值）。 */
  defaultThinkingLevel?: ThinkingLevel;
  /** 总控 Div 气泡回复模式（缺省为内置 off 或继承绑定角色配置；外部 IM 通道仍强制 off）。 */
  divMode?: DivBubbleMode;
  /** 总控使用的助手角色 id；缺省 = 使用内置轻量「个人总控」（`personal-concierge`）。 */
  agentId?: string;
  /** Personal 模式下唯一对外提供服务的 IM 通道 id；缺省自动选取已启用的主通道（飞书优先）。 */
  primaryChannelId?: string;
  /**
   * 是否启用「对外单一 IM 通道」：缺省 true（旧配置行为不变）。
   * false = 个人总控仅桌面端运行——不绑定主通道、不建立任何 IM 连接（消息通道里的
   * 原配置原样保留，重新开启或切回工作台即恢复）。用户显式关闭才停用。
   */
  channelEnabled?: boolean;
  /** 后台派发任务的默认权限上限；缺省 `"workspace"`（工作区内写放行，高风险审批回传单 Bot）。 */
  workerAccessMode?: AccessMode;
  /** 主动巡检/拟派单策略（缺省 `"auto"`；设为 `"observe"` 时先生成建议卡待一键确认）。 */
  proactiveMode?: PersonalProactiveMode;
  /** 多任务后台回报汇聚策略（缺省 `"digest"`：定时阶段汇报 + 全部完成汇总）。 */
  callbackPolicy?: PersonalCallbackPolicy;
  /** `digest` 模式下中途阶段播报最小间隔秒数（缺省 180 秒，范围 30–1800）。 */
  callbackDigestIntervalSeconds?: number;
  /** 显式项目路由表（由 roster_list 置顶返回）。 */
  routes?: PersonalDispatchRoute[];
  /** 个人日常主目录（Home，可选）：日常问答、文档整理与飞书收件箱的默认落点；未指定业务项目时优先使用，不依赖工程页历史目录。 */
  homeWorkspace?: string;
  /** 可调度专业助手白名单（空/缺省 = 全部未归档专业助手）。 */
  allowedAgentIds?: string[];
  /** 是否允许 Personal 模式下同时保持多条已启用 IM 通道并行在线（默认 false，沿用单一 Bot 收敛；开启后按来源通道原路回发）。 */
  multiChannelEnabled?: boolean;
  /** 是否开机静默启动到托盘（默认 false；开启后登录系统时仅托盘常驻，不弹主窗口）。 */
  autoStartHidden?: boolean;
  /** 低打扰主动节律配置（早间简报 / 待办到期提醒 / 免打扰时段，默认全 OFF）。 */
  proactiveRhythm?: PersonalProactiveRhythmSettings;
  /** 深度自治实验能力（压缩前刷盘 / 空闲记忆整理 / 前台只读速览，默认全 OFF）。 */
  autonomy?: PersonalAutonomySettings;
  /** 个人总控主线会话文件路径（桌面 Personal 模式与外部单一 Bot 共用同一条主线）。 */
  mainSessionPath?: string;
}

export interface DesktopSettings {
  version: 2;
  /** 全局快捷键（v1 只有命令面板的开关；见 shared/shortcuts.ts）。 */
  shortcuts?: ShortcutsSettings;
  /** 上下文自动压缩策略（见 shared/compaction.ts；缺省沿用 Pi 原生配置）。 */
  compaction?: CompactionSettings;
  /** 长文本粘贴自动折叠配置（见 shared/pasted-text.ts；缺省默认开启 500 字 / 15 行）。 */
  pastedTextFold?: PastedTextFoldSettings;
  /** @deprecated（仅迁移期读取）旧版全局工作区；由 lastWorkspace 取代，不再写入。 */
  workspace?: string;
  /** @deprecated（仅迁移期读取）每助手最后使用的工作区；工作区归属以会话 record.workspace 为准，不再写入/参与 UI。 */
  agentWorkspaces?: Record<string, string>;
  /** 全局最后工作区：由 runtime-context 在激活成功后持久化；启动恢复优先读它。 */
  lastWorkspace?: string;
  /** 默认工作区：最近工作区全部失效时的一次性兜底；未自定义时使用内置目录 <agentDir>/workspace-default（mkdir 幂等创建）。设置页「通用」tab 可改。 */
  defaultWorkspace?: string;
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
  accessMode: AccessMode;
  providers: ProviderSettings[];
  agents: AgentProfile[];
  currentAgentId: string;
  appearance: AppearanceSettings;
  vision?: VisionSettings;
  /** 长期记忆总开关（见 MemorySettings）。 */
  memory?: MemorySettings;
  hooks?: HooksSettings;
  browser?: BrowserSettings;
  /** Jev 快速决策通路（实验性，缺省关闭）。 */
  jev?: JevSettings;
  /**
   * 内网 Skill 商店（LanSkills）连接配置：`{baseUrl, name?}`，缺省 = 未配置。
   * 由独立的 `skill-store.source.save/clear` 命令维护（不进 settings.save 的 Pick）；
   * `baseUrl` 由主进程在转发 `skill-store.*` 时注入 utility（utility 无 Electron API）。
   */
  intranetStore?: SkillStoreIntranetSettings;
  /**
   * 自定义作品市场连接配置：`{baseUrl, name?}`，内网/外网通用（亦支持静态 .json 索引），缺省 = 未配置。
   * 由独立的 `gallery-market.source.save/clear` 命令维护（不进 settings.save 的 Pick）；
   * `baseUrl` 由主进程在转发 `gallery-market.*` 时注入 utility。
   */
  galleryMarket?: GalleryMarketSettings;
  /**
   * 自定义主题商店连接配置：`{baseUrl, name?}`，与作品市场共用同一服务端（用 `/themes` URL 区分），亦支持静态 `.json` 索引。
   * 由独立的 `theme-market.source.save/clear` 命令维护（不进 settings.save 的 Pick）；主进程独占读写。
   */
  themeMarket?: ThemeMarketSettings;
  /**
   * 内网自动更新（PkgStore）与独立运行时扩展包配置：
   * 由独立的 `intranet-update.config.save/clear` 与 `intranet-update.runtime.choose-dir` 维护
   * （刻意不进 settings.save 的 Pick）；`normalizeIntranetUpdate` 是唯一读入口，`migrateSettings` 必须读回。
   */
  intranetUpdate?: IntranetUpdateSettings;
  /**
   * IM 通道（2026-11-12 飞书长连接 P1）：总开关 + 各通道配置。
   * 缺省不落这个字段（未配置 = 不建连接）；`normalizeIm`（src/main/settings.ts）
   * 是唯一读入口，`migrateSettings` 必须读回，否则下次任意设置写入会把它抹掉。
   */
  im?: ImSettings;
  /**
   * 移动端远程桥接配置（独立写入口 `remote.settings.save`，不进 settings.save 的 Pick）：
   * `normalizeRemoteSettings`（shared/remote.ts）是唯一读入口，`migrateSettings` 必须读回。
   */
  remote?: RemoteBridgeSettings;
  /**
   * Personal Agent 单入口总控模式配置（独立写入口 `personal.save`，不进 settings.save 的 Pick）：
   * `normalizePersonalSettings`（shared/personal.ts）是唯一读入口，`migrateSettings` 必须读回。
   */
  personal?: PersonalModeSettings;
  /**
   * 全局 Codex CLI 接入配置（首版单个）：开关 + 可执行文件路径 + 访问上限。
   * 由独立的 `codex.settings.save` 维护（刻意**不进** settings.save 的 Pick：日常保存
   * 其它设置不能把这份配置抹掉）；`normalizeCodexCliSettings`（shared/codex.ts）是唯一读入口，
   * `migrateSettings` 必须读回，否则下次任意设置写入会把它从磁盘删掉。
   */
  codex?: CodexCliSettings;
  /**
   * 全局 Antigravity CLI（`agy`）接入配置：开关 + 可执行文件路径 + 访问上限 + 可选默认模型。
   * 由独立的 `antigravity.settings.save` 维护（刻意**不进** settings.save 的 Pick：日常保存
   * 其它设置不能把这份配置抹掉）；`normalizeAntigravityCliSettings`（shared/antigravity.ts）
   * 是唯一读入口，`migrateSettings` 必须读回，否则下次任意设置写入会把它从磁盘删掉。
   */
  antigravity?: AntigravityCliSettings;
  computer?: ComputerSettings;
  checkpoint?: CheckpointSettings;
  ssh?: SshSettings;
  customProvider?: CustomProviderSettings;
  customProviderKeyConfigured?: boolean;
  /** 仅由主进程 bootstrap 填充：TypeSafe 密钥是否已保存（明文永不进 settings.json，也永不跨进程）。 */
  jevKeyConfigured?: boolean;
  /** 置顶的会话文件路径（用户动作，按归一化匹配键比较；见 session-scope.ts）。 */
  pinnedSessionPaths?: string[];
  /**
   * 已归档（软归档）的会话文件路径。与 pinnedSessionPaths 同构：只存路径、
   * 按 sessionPathKey 归一化比较、设置页不渲染、不进 settings.save 的 Pick
   * （由独立的 session.archive 命令读写）。
   */
  archivedSessionPaths?: string[];
}

export interface ShortcutsSettings {
  /** 全局呼出命令面板的加速键；空/缺省 = 不注册。 */
  paletteHotkey?: string;
}

/** checkpoint 回滚总开关，语义与 memory/hooks/browser 相同：缺省视为启用。 */
export interface CheckpointSettings {
  enabled?: boolean;
}

/** 单个文件的回滚结果；action=skipped 时 detail 说明原因。toolCallIds 供渲染端把行标记为已回滚。 */
export interface CheckpointRollbackResult {
  relativePath: string;
  /** 跨同组兄弟工作区修改时记录的目标工作区路径；单工作区改动省略。 */
  workspace?: string;
  action: "restored" | "deleted" | "skipped";
  detail?: string;
  /** 该文件在本回复内被改动的全部调用 id；skipped 时缺省。 */
  toolCallIds?: string[];
}

/** 回滚目标：单个文件 + 它在该回复内被改动的全部工具调用 id（主进程据此取该文件最早快照 = 回复动手前状态）。 */
export interface CheckpointRollbackTarget {
  relativePath: string;
  /** 跨同组兄弟工作区修改时记录的目标工作区路径；单工作区改动省略。 */
  workspace?: string;
  toolCallIds: string[];
}

export interface ImageAttachment {
  kind: "image";
  name: string;
  mimeType: string;
  size: number;
  data: string;
  /** 工作区相对路径：工作区内原图直接指向原路径，工作区外图片或剪贴板图片落盘到 `.pidesktop/attachments/`。 */
  relativePath?: string;
}

export interface FileAttachment {
  kind: "file";
  name: string;
  /** Workspace-relative path. Absolute paths must never cross the renderer/runtime protocol. */
  path: string;
  relativePath: string;
  size: number;
}

export interface TextAttachment {
  kind: "text";
  /** 渲染端与发送载荷用来关联行内胶囊与尾部具名正文块的唯一标识。 */
  id: string;
  name: string;
  content: string;
  size: number;
}

export type PromptAttachment = ImageAttachment | FileAttachment | TextAttachment;

/**
 * 本机文件 → 聊天附件的一次导入请求（加号对话框、拖拽、Ctrl+V 粘贴、文件树「添加到聊天」共用）。
 * 附件不挑来源：工作区外的文件（含图片）由主进程复制进目标工作区的 `.pidesktop/attachments/`；
 * 工作区内的文件直接保留原工作区相对路径，不重复拷贝。
 */
export interface AttachmentImportRequest {
  /** 目标会话工作区（外部文件与外部图片复制到这里；未打开工作区时图片仍可先内联 base64）。 */
  workspace?: string;
  /** 本机绝对路径（拖拽 / 粘贴 / 剪贴板带路径的文件）。 */
  paths?: string[];
  /** 工作区相对文件（侧栏文件树「添加到聊天」）；来源工作区可以和目标工作区不同。 */
  workspaceFiles?: Array<{ workspace: string; relativePath: string }>;
}

/** 导入结果：成功项照常返回，失败原因按条聚合（一个坏文件不拖垮整批）。 */
export interface AttachmentImportOutcome {
  attachments: PromptAttachment[];
  errors: string[];
}

export type MessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-call"; id: string; name: string; arguments: unknown }
  | { type: "image"; mimeType: string; data: string };

export interface ChatMessageDirectAgent {
  id: string;
  name: string;
  avatar?: string;
  taskId?: string;
  runId?: string;
  sessionId?: string;
  workspace?: string;
  /** dispatch=刚直连派发中的过渡态；result=专职助手已返回最终结果（同 taskId 的 dispatch 过渡气泡会自动被替换）。 */
  stage?: "dispatch" | "result";
  /** 简洁状态标签（如「处理中」「已完成」「待拍板」「执行异常」），展示在头部栏而非污染回复正文。 */
  statusLabel?: string;
  changedFileCount?: number;
  worktreeBranch?: string;
}

export interface ChatMessage {
  id: string;
  /**
   * Stable identifier for the underlying Pi message object. The same Pi
   * message keeps one uuid across its partial (streaming) and final frames,
   * letting the renderer update a bubble in place instead of re-appending.
   * Omitted on snapshots produced before this field existed.
   */
  uuid?: string;
  role: "user" | "assistant" | "extension";
  timestamp: number;
  blocks: MessageBlock[];
  extension?: { customType: string; details?: unknown };
  /** Desktop-generated control messages are visible but not editable or regenerable. */
  control?: "compact";
  /** Personal 主线 `@助手` 直呼时，该条回复归属的专职 Bot 署名元信息。 */
  directAgent?: ChatMessageDirectAgent;
  /**
   * 本消息携带的斜杠调用（Skill / 自定义命令），按选择顺序排列——一条消息可挂
   * 多个、可混搭（composer 多次「空格 + /」挑选）。气泡按此渲染徽标、编辑重发
   * 按此回填 chips。历史消息里的旧 marker（单 skill / 单命令）由 message-normalize
   * 归一成只含一项的数组，读旧会话没有差异。
   */
  invocations?: SlashInvocation[];
  attachments?: Array<{ kind: PromptAttachment["kind"]; name: string; relativePath?: string }>;
  /** 粘贴文本附件（由 message-normalize 从尾部具名块提取，供气泡行内胶囊点击查看与重新编辑还原）。 */
  pastedTexts?: Array<{ id: string; name: string; content: string }>;
  /** 图片附件元数据（按 image block 顺序对应，供气泡行内 `图片「name」` 胶囊定位并放大对应图片）。 */
  imageAttachments?: Array<{ name: string; relativePath: string }>;
  streaming?: boolean;
  error?: string;
  /**
   * 该条 assistant 消息以「中止」结束（用户点停止；Pi 的 stopReason=aborted）。
   * 与 error 互斥：中止不是失败，各家 SDK 的中止英文原文（This operation was
   * aborted / Request aborted …）已在归一化时剥离，渲染端只显示中性「已停止生成」。
   */
  aborted?: boolean;
}

export interface TurnTiming {
  startedAt: number;
  answerStartedAt?: number;
  completedAt?: number;
}

/**
 * dsh（deepseek-harness）风格的会话性能统计，驱动输入框下方的状态行。
 * 时间指标（llmMs/toolMs/ttft/decode）只在进程存活期内累计——时间戳不进
 * JSONL，恢复会话时只回填可从 transcript 重派的计数字段；口径见 speed-stats.ts。
 */
export interface SpeedStats {
  /** 用户轮次数：每次发送/重新生成（beginTurn）计 1。 */
  turns: number;
  /** 模型调用步数：每个有效完成的 assistant 消息（一次 turn 周期）= 1 步。 */
  steps: number;
  /** LLM 耗时累计（ms）：Σ(assistant 消息完成 − 该步 turn_start)，不含工具执行。 */
  llmMs: number;
  /** 工具执行耗时累计（ms）：Σ(tool_execution_end − start)。 */
  toolMs: number;
  /** 首 token 延迟累计与计步数（出现过流式首帧的步）；平均 = ttftMs / ttftSteps。 */
  ttftMs: number;
  ttftSteps: number;
  /** 解码阶段（首帧 → 消息完成）累计，只统计带 usage 的步；tok/s = decodeTokens / decodeMs。 */
  decodeTokens: number;
  decodeMs: number;
  /** 会话累计计费输入（input+cacheRead+cacheWrite）与输出 token；与缓存命中率同源（runtime-context-usage）。 */
  promptTokens: number;
  outputTokens: number;
  /**
   * 流式中的实时读数（message_update 节流帧上更新，消息完成即清除）：
   * tokens 是当前步部分消息的本地估算（chars/4，含 thinking/toolCall），与
   * 最终 usage 不同源——实时显示用，收步后被累计口径接管。等待首 token
   * 期间 firstTokenAt 缺省，渲染层按 startedAt 显示计时。
   */
  live?: { startedAt: number; firstTokenAt?: number; tokens: number };
}

/**
 * 当前会话上下文窗口占用估算（Pi 的 AgentSession.getContextUsage()，
 * 跟随激活会话）。窗口大小来自模型定义，token 数优先取最后一次
 * LLM 响应的真实 usage，其后新消息按 chars/4 估算。
 */
export interface ContextUsage {
  /** 估算上下文 token 数；压缩后、下一次 LLM 响应前不可知，为 null。 */
  tokens: number | null;
  /** 模型上下文窗口（token 数）。 */
  contextWindow: number;
  /** 相对上下文窗口的百分比；tokens 未知时为 null。 */
  percent: number | null;
  /**
   * 会话累计缓存命中率：ΣcacheRead / Σ(input + cacheRead + cacheWrite)，
   * 与 claude-stat / pi CLI 的 CH 指标同源。累计口径平滑（瞬时值会随工具
   * 结果回填剧烈波动）。没有可用 usage（未发过请求、中转站不报 usage）
   * 时为 null。独立于 tokens——压缩后估算未知时累计命中率仍有意义。
   */
  cacheHitRate: number | null;
  /**
   * 三段近似构成（token 估算）：系统提示词 / 活动工具 schema / 对话消息。
   * 纯本地启发式（chars/4 + 开销），与 tokens 不同源——三行带 ~ 前缀展示，
   * 加总不必等于 tokens（dsh 同款语义）。仅在稳定边界（消息完成/压缩/切模型）
   * 重算，流式期间沿用上一帧。
   */
  breakdown?: ContextUsageBreakdown;
}

/** 上下文三段明细的本地估算（ContextUsage.breakdown）。 */
export interface ContextUsageBreakdown {
  system: number;
  tools: number;
  messages: number;
}

/**
 * 上下文中心（会话成分页）的按需快照。
 *
 * 与 `ContextUsage` 的分工：占用总量与三段明细仍在快照里（输入框徽标），这份数据
 * 只回答「这些字是什么、从哪来」——系统提示词原文与分段、活动工具声明、消息构成、
 * 运行参数。它**不进 50ms 状态帧**：体积随提示词与工具 schema 增长（几十 KB），
 * 只由 `session.inspect` 命令按需拉取。
 *
 * 时间口径：提示词与工具是「会话创建时冻结」的（Pi 的 systemPrompt / 声明集），
 * 资源清单是「当前配置」，UI 必须把两者分开标注，不能把设置页的现状冒充成模型
 * 真正看到的内容。
 */
export interface ContextInspection {
  at: number;
  sessionId: string;
  agentId: string;
  agentName: string;
  model?: { provider: string; id: string; contextWindow?: number; maxTokens?: number };
  thinkingLevel: ThinkingLevel;
  usage?: ContextUsage;
  prompt: {
    /** `session.systemPrompt` 原文（模型实际拼接的样子）。 */
    text: string;
    /** 应用按固定顺序拼接的块（preamble 内部）。present=false = 当前配置有、本会话没注入。 */
    blocks: ContextPromptBlock[];
    /** preamble 里没被任何块覆盖的前导文本（自定义基础提示词 / 未适配的段）；通常为空。 */
    leading?: { chars: number; text: string };
    /** 折叠后的 XML 分段（cwd / mcp_servers / 未来的自定义分段）。 */
    sections: ContextPromptSection[];
    /** 运行中追加的 system 消息（工具集变化等）；通常为空。 */
    extraSystemMessages: { chars: number; preview: string }[];
    /** 每回合由 before_agent_start 追加的尾部注入；只在下一回合请求里生效。 */
    turnInjections: ContextTurnInjection[];
  };
  tools: {
    /** 真正声明给模型的活动工具（session.state.tools，已应用 prepareLoadout 投影）。 */
    declared: ContextToolDeclaration[];
    /** 已注册但未声明（codemode / deferred 曝光）：不占前缀，只在脚本里可调。 */
    undeclared: { name: string; exposure: string; source: string }[];
  };
  messages: {
    total: number;
    byRole: { role: "user" | "assistant" | "toolResult" | "system"; count: number; tokens: number }[];
    /** 单条估算最大的前 5 条（谁在吃上下文）。 */
    top: { role: string; tokens: number; preview: string }[];
    images: number;
  };
  runtime: { label: string; value: string; note?: string; frozen?: boolean }[];
}

/** 系统提示词 preamble 里的一个应用注入块（按构建器标记切出的真实冻结文本）。 */
export interface ContextPromptBlock {
  id: string;
  label: string;
  origin: string;
  /** 本会话冻结的 preamble 里找到该块；false = 当前配置有、会话里没注入。 */
  present: boolean;
  chars: number;
  text: string;
}

/** 折叠后的系统提示词 XML 分段。 */
export interface ContextPromptSection {
  name: string;
  origin: string;
  chars: number;
  text: string;
}

/** 下一回合会追加到系统提示词尾部的注入（不进转录）。 */
export interface ContextTurnInjection {
  label: string;
  origin: string;
  active: boolean;
  chars: number;
  text?: string;
}

/** 活动工具声明。parameters 是下发给模型的 JSON 文本（超长时已截断）。 */
export interface ContextToolDeclaration {
  name: string;
  description: string;
  parameters: string;
  /** 本地估算（声明 JSON / 4 + 4）。 */
  tokens: number;
  exposure: "direct" | "codemode" | "deferred" | "unknown";
  source: "builtin" | "app" | "mcp" | "other";
  guideline?: string;
}

// ─── 用量统计（usage.stats.request → usage-stats-result）───

/** 聚合后的单项用量小计；四类维度（总览/按天/按模型/按会话）共用。 */
export interface UsageAmount {
  /** LLM 请求次数（每条有效 assistant 消息 = 1 次）。 */
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** 推理 token（部分模型才返回，全量累加）。 */
  reasoning?: number;
  /** 服务商报告的成本（多数中转报 0，有值才有意义）。 */
  cost: number;
}

export interface UsageTotals extends UsageAmount {
  /** 缓存命中率 %：cacheRead/(input+cacheRead+cacheWrite)；无计费输入时为 null。 */
  cacheHitRate: number | null;
  /** 覆盖范围内最早/最新的消息时间戳（毫秒）。 */
  firstAt?: number;
  lastAt?: number;
}

export interface UsageDayEntry extends UsageAmount {
  /** 本地时区日期 YYYY-MM-DD（按消息时间戳）。 */
  date: string;
}

export interface UsageModelEntry extends UsageAmount {
  model: string;
  provider: string;
  lastAt: number;
}

export interface UsageAgentEntry extends UsageAmount {
  agentId: string;
}

export interface UsageSessionEntry extends UsageAmount {
  agentId: string;
  sessionPath: string;
  /** 首条 user 消息前 60 字符；无 user 消息时用文件名。 */
  title: string;
  lastAt: number;
}

export interface UsageStats {
  generatedAt: number;
  /** 本次实际解析的会话文件数（缓存命中跳过的不计）。 */
  scannedFiles: number;
  scanMs: number;
  total: UsageTotals;
  /** 按本地日期升序。 */
  byDay: UsageDayEntry[];
  /** 按累计输出 token 降序。 */
  byModel: UsageModelEntry[];
  /** 按累计输出 token 降序（助手筛选下拉的数据源）。 */
  byAgent: UsageAgentEntry[];
  /** 最近使用的会话（按 lastAt 降序，截前 60 条）。 */
  bySession: UsageSessionEntry[];
}

export interface ToolExecution {
  id: string;
  name: string;
  args: unknown;
  /** aborted = 用户中止导致的结束（区别于工具自身失败的 error）。 */
  status: "running" | "completed" | "error" | "aborted";
  startedAt: number;
  completedAt?: number;
  output?: string;
  patch?: string;
  /** Workspace-relative file changed by a write/edit tool. */
  changedFile?: { relativePath: string; workspace?: string };
  /**
   * 交付产物：本次工具调用产出/改动的工作区内文件（可多个）。
   * edit/write 直接取路径；其它产出型工具（bash、MCP 等）从工具结果文本
   * 解析候选路径并校验存在性后回填。changedFile 为其单文件兼容形态，
   * 渲染端优先读取本数组。跨同组兄弟仓库改动时带 `workspace` 标识所属仓。
   */
  changedFiles?: { relativePath: string; workspace?: string }[];
  /** delegate_agent 的实时/最终委派进度（见 DelegationProgress）；其余工具缺省。 */
  delegation?: DelegationProgress;
  /**
   * 本次调用是另一个工具在运行时发起的嵌套调用（如 codemode 脚本里的 tool 调用），
   * 值为父工具调用的 toolCallId（Pi 的 `parentToolCallId`）。普通调用缺省。
   */
  parentToolCallId?: string;
}

/** 子代理执行中的一步（对应子会话的一次工具调用）。 */
export interface DelegationStep {
  /** 子会话内的 toolCallId，用于完整记录查看时对齐。 */
  toolCallId: string;
  tool: string;
  /** 人类可读摘要（summarizeArgs 生成，如命令行、文件路径），≤120 字符。 */
  label: string;
  /** aborted = 父会话被用户中止时封口的未完成步骤（渲染中性图标，不转圈不报错）。 */
  status: "running" | "completed" | "error" | "aborted";
  startedAt: number;
  completedAt?: number;
}

/** delegate_agent 工具执行的实时/最终进度，挂 ToolExecution.delegation。 */
export interface DelegationProgress {
  childSessionId: string;
  /** 子会话 JSONL 绝对路径（完整记录查看的入口凭据）。 */
  childSessionFile: string;
  /** 命中的自定义子智能体名（未命中时无此字段，走 role 渲染）。 */
  subagentName?: string;
  subagentColor?: string;
  role: DelegationRole;
  model: { provider: string; id: string };
  /**
   * 本次委派**实际生效**的思考等级（子模型能力钳制后的值，取自子会话本身）。
   * 定义未设档位时为继承来的主会话档位；旧记录无此字段（可选）。
   */
  thinkingLevel?: ThinkingLevel;
  /** 运行来源：缺省 = Pi 内置子会话；`"codex"` = 本机 Codex CLI；`"antigravity"` = 本机 Antigravity CLI（`agy acp`）。 */
  backend?: "codex" | "antigravity";
  steps: DelegationStep[];
}

/**
 * DelegationProgress 形状校验（details 会经 JSONL 持久化/恢复，需防御脏数据；
 * 渲染端与 session-history 恢复共用）。
 */
export function isDelegationProgress(value: unknown): value is DelegationProgress {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<DelegationProgress>;
  return typeof record.childSessionId === "string"
    && typeof record.childSessionFile === "string"
    && typeof record.role === "string"
    && Array.isArray(record.steps);
}

export type WorkspaceFilePreviewKind = "markdown" | "code" | "html" | "svg" | "image" | "text" | "binary" | "pdf" | "office" | "drawio";

export type OfficeFileFormat = "docx" | "doc" | "xlsx" | "xls" | "csv" | "tsv" | "pptx" | "ppt";

/** 系统为某文件扩展名注册的关联应用（如 WPS、Word、VS Code）。 */
export interface FileApplicationInfo {
  id: string;
  name: string;
  /** 32×32 PNG data URL；提取不到时省略。 */
  icon?: string;
  isDefault?: boolean;
}

export type OfficePdfEngine = "libreoffice" | "ms-office" | "wps";

export type OfficePdfConvertResult =
  | { ok: true; url: string; engine: OfficePdfEngine; cached: boolean }
  | { ok: false; reason: "no-engine" | "unsupported" | "timeout" | "failed"; message: string };

/** 图片预览内联为 base64 数据 URL 的体积上限（与聊天附件 20MB 限制一致）。 */
export const IMAGE_PREVIEW_LIMIT_BYTES = 20 * 1024 * 1024;

export interface WorkspaceFilePreview {
  relativePath: string;
  name: string;
  kind: WorkspaceFilePreviewKind;
  size: number;
  language?: string;
  mimeType?: string;
  officeFormat?: OfficeFileFormat;
  content?: string;
  data?: string;
  truncated?: boolean;
  /** 文件所在工作区的真实（realpath）根目录，编辑后必须写回该工作区。 */
  workspace?: string;
}

/** 文件树「添加到聊天」前的体积探测结果（组装 FileAttachment 用）。 */
export interface WorkspaceFileStat {
  name: string;
  relativePath: string;
  size: number;
}

export interface WorkspaceFileWriteResult {
  saved: true;
  size: number;
  relativePath: string;
}

/** 工作区文件预览的自定义协议：PDF 等大文件由主进程流式读取，避免内联拷贝。 */
export const PREVIEW_FILE_SCHEME = "pidesktop-file";

/** 内置离线 draw.io 静态资源在 pidesktop-file:// 协议下的固定 host。 */
export const DRAWIO_PROTOCOL_HOST = "drawio";

/** 生成内置离线 draw.io 资源的协议 URL（默认指向 index.html）。 */
export function drawioAssetUrl(relativePath = "index.html"): string {
  const clean = relativePath.replace(/^\/+/u, "");
  return `${PREVIEW_FILE_SCHEME}://${DRAWIO_PROTOCOL_HOST}/${clean || "index.html"}`;
}

/**
 * 生成工作区文件的协议 URL，形如 pidesktop-file://preview/<enc(workspace)>/<enc(relativePath)>。
 * 工作区与相对路径分别 encodeURIComponent 后以 path 段承载（host 会被小写化，不能放路径）。
 * Windows 反斜杠必须先换成正斜杠：scheme 注册为 standard 时 URL 解析器会把 `%5C`
 * 规范化成路径分隔符并丢弃，workspace 段会被拆散（图片/PDF 一并 404）。
 */
export function workspaceFilePreviewUrl(workspace: string, relativePath: string): string {
  const root = workspace.replaceAll("\\", "/");
  const relative = relativePath.replaceAll("\\", "/");
  return `${PREVIEW_FILE_SCHEME}://preview/${encodeURIComponent(root)}/${encodeURIComponent(relative)}`;
}

/** 解析预览 URL，返回 {""} 表示非法；分段解码，path 段缺失/多余一律拒绝。 */
export function parseWorkspaceFilePreviewUrl(input: string): { workspace: string; relativePath: string } | undefined {
  try {
    const url = new URL(input);
    if (url.protocol !== `${PREVIEW_FILE_SCHEME}:` || url.hostname !== "preview") return undefined;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 2) return undefined;
    const workspace = decodeURIComponent(segments[0]!);
    const relativePath = decodeURIComponent(segments[1]!);
    if (!workspace || !relativePath || relativePath.includes("..")) return undefined;
    return { workspace, relativePath };
  } catch {
    return undefined;
  }
}

const OFFICE_PDF_TOKEN = /^[a-zA-Z0-9_-]{8,64}$/u;

/** Office 本机转换产出的临时 PDF 协议 URL（仅接受主进程签发的受控 token）。 */
export function officePdfPreviewUrl(token: string): string {
  return `${PREVIEW_FILE_SCHEME}://office-pdf/${encodeURIComponent(token)}.pdf`;
}

/** 解析 Office 转换 PDF 的协议 URL；格式非法一律返回 undefined。 */
export function parseOfficePdfPreviewUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (url.protocol !== `${PREVIEW_FILE_SCHEME}:` || url.hostname !== "office-pdf") return undefined;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return undefined;
    const raw = decodeURIComponent(segments[0]!);
    if (!raw.endsWith(".pdf")) return undefined;
    const token = raw.slice(0, -4);
    return OFFICE_PDF_TOKEN.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 面板作品的稳定 origin（host 段）。
 *
 * 为什么需要它（2026-10-10 根因修复）：面板窗口原先由 loopback 静态服务承载
 * （`http://127.0.0.1:<listen(0) 随机端口>/w/<token>/…`），而 localStorage / IndexedDB
 * 按 **origin（scheme+host+端口）** 隔离 —— 端口每次启动都变 ⇒ 每次都是全新空存储，
 * 作品看起来「数据丢了」。改成由平台自定义协议承载后，origin 只由作品 id 决定，
 * 跨启动永久稳定，且按作品互相隔离。
 *
 * 可读优先：app 生成的 id 形如 `g-0b5c16e7f1e9`，本身就是合法 host label，直接用
 * `w-g-0b5c16e7f1e9`（便于在 DevTools / profile 目录里肉眼对号）；只有被手改成
 * 非法 host 字符的 id 才退到哈希（永不产出非法 host，也永不与其他作品撞车）。
 */
export const PANEL_WORK_HOST_PREFIX = "w-";

/** host 安全的 id：小写字母数字与连字符、不以连字符结尾、总长留出前缀余量（label ≤ 63）。 */
const HOST_SAFE_APP_ID = /^[a-z0-9][a-z0-9-]{0,40}$/u;
const PANEL_WORK_HOST = /^w-[a-z0-9][a-z0-9-]{0,40}$/u;

/** 64 位 FNV-1a（纯 JS 同步实现；渲染端也会加载本模块，不能引 node:crypto）。 */
function fnv1a64Hex(value: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash ^ BigInt(value.charCodeAt(index))) & 0xffffffffffffffffn;
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** 作品 id → 面板 host（同一 id 永远同一 host；不同 id 正常路径下不同 host）。 */
export function panelWorkHost(appId: string): string {
  const id = appId.trim();
  if (HOST_SAFE_APP_ID.test(id) && !id.endsWith("-")) return `${PANEL_WORK_HOST_PREFIX}${id}`;
  return `${PANEL_WORK_HOST_PREFIX}${fnv1a64Hex(id)}`;
}

/** 这个 host 是平台给面板作品的（`theme` / `preview` 两条既有通路不在此列）。 */
export function isPanelWorkHost(host: string): boolean {
  return PANEL_WORK_HOST.test(host);
}

/**
 * 面板入口的协议 URL：`pidesktop-file://<host>/<入口相对工作区的各段>`。
 *
 * 与 `workspaceFilePreviewUrl` 的关键区别：**段间保留真实 `/`**（每段各自
 * encodeURIComponent）。面板是一个网页，`./style.css`、`../shared/lib.js`、
 * `/assets/x.js` 都要按目录语义解析；把整串路径编码成一段会让相对资源全错位。
 * 挂载根 = 工作区（与原先静态服务的挂载口径一致），所以根相对路径也照旧可用。
 */
export function panelWorkUrl(host: string, relativePath: string): string {
  const segments = relativePath
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  return `${PREVIEW_FILE_SCHEME}://${host}/${segments.map((part) => encodeURIComponent(part)).join("/")}`;
}

/**
 * 解析面板 URL，返回 host 与工作区相对路径；非法（非本 scheme / 非面板 host /
 * 含 `..` 或解码后夹带分隔符的段）一律返回 undefined。
 *
 * 工作区不在 URL 里：主进程有一张 host → 工作区的挂载表（开面板时注册、关窗时摘除），
 * 所以这里只负责「路径」这一段。
 */
export function parsePanelWorkUrl(input: string): { host: string; relativePath: string } | undefined {
  try {
    const url = new URL(input);
    if (url.protocol !== `${PREVIEW_FILE_SCHEME}:` || !isPanelWorkHost(url.hostname)) return undefined;
    const segments = url.pathname.split("/").filter((part) => part !== "");
    if (segments.length === 0) return undefined;
    const parts = segments.map((segment) => decodeURIComponent(segment));
    for (const part of parts) {
      if (part === "" || part === "." || part === ".." || part.includes("/") || part.includes("\\")) return undefined;
    }
    return { host: url.hostname, relativePath: parts.join("/") };
  } catch {
    return undefined;
  }
}

export interface WorkspaceDirectoryEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface WorkspaceDirectoryListing {
  relativePath: string;
  entries: WorkspaceDirectoryEntry[];
}

/** 工作区目录树的新建/删除/重命名操作结果。 */
export interface WorkspaceEntryResult {
  /** 操作生效后的工作区相对路径（重命名为新路径，其余为原路径）。 */
  relativePath: string;
}

/** 输入框 @ 提及的工作区文件/目录搜索结果条目。 */
export interface WorkspaceFileSearchEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface WorkspaceFileSearchResult {
  entries: WorkspaceFileSearchEntry[];
}

export interface BrowserPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 浏览器三态权属中的人工接管状态（AI 主动交接 or 用户主动接管）。 */
export interface BrowserHandoffState {
  mode: "delegated" | "takeover";
  reason: string;
  startedAt: number;
  resumeUrl?: string;
}

export interface BrowserPreviewState {
  attached: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  /** AI 正在操作此标签页时的操作描述（如「点击 @e3」）；缺省表示无 AI 操作。 */
  automating?: string;
  /** 人工接管状态（AI 主动交接或用户主动接管）；缺省表示 AI 持有控制权或空闲。 */
  handoff?: BrowserHandoffState;
  /** 该标签页归属于后台自动化会话（关闭预览/切走时无缝放回隐藏宿主继续跑，不杀会话）。 */
  backgroundOwned?: boolean;
  /** 该标签页当前是否正托管在隐藏后台宿主中（false/缺省表示在主窗口前台或未挂载）。 */
  background?: boolean;
  /** 该标签页当前是否已零刷新弹出到独立 1280×800 浏览器窗口中。 */
  poppedOut?: boolean;
  /** 页面实测内容尺寸（旧字段保留向后兼容；浏览器视口真值统一由 viewport 承载）。 */
  contentWidth?: number;
  contentHeight?: number;
  /** 浏览器视口与设备仿真生效状态（主进程单一真值源）。 */
  viewport?: BrowserViewportState;
  /**
   * 作品「运行」的一次性导航目标（tab-meta 命令写入，随状态推送）。渲染端只
   * 消费一次（sessionStorage 标记）——切标签/折叠面板回来不重复导航，也不会
   * 冲掉用户后来的手动导航。
   */
  initialUrl?: string;
  /** 该标签页所属的作品 id（渲染端据此清理，防 tabId 复用串味）。 */
  galleryId?: string;
  /** 人工下载的生效配置（打开下载菜单时读回、更改后随状态推送）。 */
  downloadPrefs?: BrowserDownloadPrefs;
  /** 等待用户决策的人工下载（按到达顺序；渲染端取第一个展示）。 */
  pendingDownloads?: BrowserPendingDownload[];
  /** 一次性提示（如「已自动保存到…」）；渲染端按 at 自行计时隐藏。 */
  downloadNotice?: BrowserDownloadNotice;
}

/** 人工（用户在预览面板里手动点）下载的生效配置。 */
export interface BrowserDownloadPrefs {
  /** 默认保存目录（永远是绝对路径；未配置时 = 系统下载目录）。 */
  dir: string;
  /** 是否每次弹出决策卡片。 */
  ask: boolean;
}

/**
 * 一次等待用户决策的人工下载。主进程在 `will-download` 里已经同步把它定向到
 * `filePath`（Electron 要求路径在回调里定死，见 browser-manual-download.ts 注释），
 * 因此「保存」= 什么都不用做，「另存为」= 事后搬移，「取消」= 中断或删文件。
 */
export interface BrowserPendingDownload {
  id: string;
  /** 页面给出的文件名（已清洗、已避让同名）。 */
  filename: string;
  url: string;
  /** 来源页域名（来源不明时为空串）。 */
  source: string;
  /** 当前目标目录与目标绝对路径。 */
  directory: string;
  filePath: string;
  /** 服务端声明的总字节数（未知时缺省）。 */
  totalBytes?: number;
  /** 字节是否已收完（收完则「另存为」是瞬时的本地搬移）。 */
  downloaded: boolean;
  /** 超时自动保存的时刻（epoch ms）。 */
  deadlineAt: number;
}

/** 下载相关的一次性提示（渲染端自行计时隐藏，不回主进程）。 */
export interface BrowserDownloadNotice {
  text: string;
  tone: "info" | "error";
  /** 产生时刻（epoch ms）——渲染端用它计时，重挂载后也不会重复弹很久。 */
  at: number;
}

export type BrowserPreviewCommand =
  | { type: "bounds"; tabId?: string; bounds: BrowserPreviewBounds }
  | { type: "visible"; tabId?: string; visible: boolean }
  | { type: "navigate"; tabId?: string; url: string }
  | { type: "back"; tabId?: string }
  | { type: "forward"; tabId?: string }
  | { type: "reload"; tabId?: string }
  | { type: "stop"; tabId?: string }
  | { type: "open-external"; tabId?: string }
  | { type: "close"; tabId?: string }
  /** 设备视口缩放（旧协议兼容入口；新调用请走 viewport 命令）。 */
  | { type: "zoom"; tabId?: string; factor: number }
  /** 浏览器视口与设备仿真配置（主进程单一真值源，按标签页隔离）。 */
  | { type: "viewport"; tabId?: string; config: Partial<BrowserViewportConfig>; reloadOnUaChange?: boolean }
  /** 独立 1280×800 浏览器弹窗开关（open=true 零刷新弹出或聚焦，open=false 收回原宿主）。 */
  | { type: "popout"; tabId?: string; open: boolean }
  /** 手动元素选择模式：开启后用户点击页面元素会被捕获并推送给渲染端。 */
  | { type: "pick-mode"; tabId?: string; enabled: boolean }
  /** 页面就地选区输入的发送结果；只回已存在的标签页。 */
  | { type: "selection-reply"; tabId: string; requestId: string; ok: boolean; error?: string }
  /**
   * 标签页元信息（作品「运行」用）：initialUrl 是「首次显示自动导航」目标，
   * 渲染端只消费一次（sessionStorage 标记），因此切标签/折叠面板回来不会
   * 重复导航、也不会把用户后来的手动导航冲掉。galleryId 标记该标签属于哪个
   * 作品（关闭时清理；重新发布会先关旧标签从而彻底重置）。不传字段 = 不改。
   */
  | { type: "tab-meta"; tabId?: string; initialUrl?: string; galleryId?: string }
  /**
   * 人工下载配置：读（回填状态）/ 写（ask 开关、chooseDir 弹系统目录选择器）。
   * 配置由主进程直接落 settings —— 不经过渲染端全局 settings，因此设置页保存
   * 别的项不会抹掉它（`mergeBrowserSettings` 兜底）。
   */
  | { type: "download-prefs"; tabId?: string }
  | { type: "download-prefs-set"; tabId?: string; ask?: boolean; chooseDir?: boolean; dir?: string }
  /** 人工下载的决策：保存（默认目录）/ 另存为（弹系统保存窗口）/ 取消。 */
  | { type: "download-decision"; tabId?: string; id: string; action: "save" | "save-as" | "cancel" };

/** 浏览器内 AI 虚拟光标与操作反馈事件（main → WebContentsView preload）。 */
export interface BrowserAiCursorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserAiCursorEvent =
  | { kind: "move"; x: number; y: number; rect?: BrowserAiCursorRect; label?: string }
  | { kind: "click"; x: number; y: number; rect?: BrowserAiCursorRect; label?: string }
  | { kind: "type"; x: number; y: number; rect?: BrowserAiCursorRect; label?: string }
  | { kind: "select"; x: number; y: number; rect?: BrowserAiCursorRect; label?: string }
  | { kind: "scroll"; direction: "up" | "down" | "left" | "right"; x?: number; y?: number; rect?: BrowserAiCursorRect; label?: string }
  | { kind: "press"; key: string; label?: string }
  | { kind: "hide"; immediate?: boolean };

/** 预览网页中用户右键选择的文本；tabId 由主进程补充。 */
export interface BrowserTextSelection {
  tabId: string;
  url: string;
  text: string;
  note: string;
  requestId: string;
  /** 可选动作：basket 加入批注篮，instant（或缺省）直接发送单条优化。 */
  mode?: "basket" | "instant";
}

/**
 * 手动元素选择结果：用户在预览浏览器点击元素后，页面 preload 在点击位置
 * 就地弹出的迷你输入卡上确认（可带备注文本），随元素一起经 main 进程转发
 * 给渲染端（browser-preview:pick 推送），写入聊天输入框或加入批注篮。
 */
export interface BrowserElementPick {
  tabId: string;
  /** 选中时刻的页面 URL（元素引用来源；同源 iframe 内的元素为该 iframe 的 URL）。 */
  url: string;
  /** 用户在就地输入卡里填写、随元素一起发送的备注（可空）。 */
  note?: string;
  /** 可选动作：basket 加入批注篮，insert（或缺省）插入聊天输入框。 */
  action?: "basket" | "insert";
  element: {
    tag: string;
    /** 从文档根（或最近的 id 锚点）到该元素的 CSS 选择器路径，AI 可用于精确定位。 */
    path?: string;
    role?: string;
    type?: string;
    /** aria-label / placeholder / alt / title 之一。 */
    name?: string;
    /** 元素的文本或值（已压缩空白、截断）。 */
    text?: string;
    /** 最近的 <a> 链接（含元素自身）。 */
    href?: string;
    /** <img> 的图片地址。 */
    src?: string;
  };
}

/**
 * 内置浏览器自动化（AI 操作内置浏览器）。工具在 utility 进程执行，
 * 操作在 main 进程通过 CDP 驱动可见预览标签页；请求经
 * RuntimeMessage["browser-automation.request"] 上行、结果经
 * RuntimeCommand["browser-automation.result"] 回传。sessionKey 是发起
 * 操作的 Pi 会话 id，main 用它维护「会话 → 标签页」绑定。
 */

/** browser_wait 的等待条件。 */
export type BrowserAutomationWait =
  | { kind: "load"; timeoutMs: number }
  | { kind: "selector"; selector: string; timeoutMs: number }
  | { kind: "url"; pattern: string; timeoutMs: number }
  | { kind: "ms"; ms: number }
  | { kind: "text"; text: string; timeoutMs: number }
  | { kind: "hidden"; selector: string; timeoutMs: number }
  | { kind: "eval"; expression: string; timeoutMs: number }
  | { kind: "networkIdle"; idleMs?: number; timeoutMs: number };

export type BrowserAutomationRequest =
  | { op: "attach" }
  /** workspace：本地文件导航（file:// / 绝对路径）挂载静态预览服务的优先根目录；snapshot=true 导航落定后直接返回首帧快照；reuse=true 优先复用已有同址标签。 */
  | { op: "navigate"; url: string; workspace?: string; snapshot?: boolean; reuse?: boolean }
  /** scope=viewport 优先/仅采视口；selector 限定子树；diff=true 同页只回报相对上次快照的增量变化。 */
  | { op: "snapshot"; scope?: "all" | "viewport"; selector?: string; diff?: boolean; includeText?: boolean }
  /**
   * Jev（TypeSafe 快速决策通路）三个原语。它们与 @eN 体系**互不相干**：
   * 元素身份用页面侧 WeakMap 分配的稳定数字 nodeId，而不是「第 N 个被收集到的
   * 元素 + 签名」。循环本身在工具层（runtime-jev.ts），主进程只负责「读一帧页面」
   * 与「执行一个已决策的动作」，因此每一步都是各自计时的独立操作。
   */
  | { op: "jevObserve" }
  | { op: "jevAct"; nodeId: number; action: JevAction; text?: string }
  | { op: "jevReset" }
  | { op: "click"; ref?: string; selector?: string; text?: string }
  | { op: "type"; ref?: string; selector?: string; label?: string; text: string; mode: "fill" | "append"; submit?: boolean }
  | { op: "press"; key: string }
  | { op: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number; ref?: string }
  | { op: "eval"; expression: string; mode: "read" | "write"; workspace?: string }
  | { op: "select"; ref?: string; selector?: string; label?: string; values: string[] }
  | { op: "upload"; ref?: string; selector?: string; files: string[] }
  | { op: "handoff"; reason: string; resumeUrl?: string; timeoutMs?: number; snapshot?: boolean }
  /**
   * 把页面中的图片原图保存到工作区（应对没有下载按钮、或图片是 blob/data/canvas 的站点）。
   * ref/selector/url 三选一：ref 与 selector 定位页面元素，url 直接给出图片地址。
   */
  | { op: "saveImage"; ref?: string; selector?: string; url?: string }
  /** ref/selector 二选一：指定后截取该元素的完整区域（clip 模式，可超出视口，无需先滚动）。 */
  | { op: "screenshot"; fullPage?: boolean; scale?: number; maxWidth?: number; format?: "png" | "jpeg"; quality?: number; ref?: string; selector?: string }
  | { op: "wait"; wait: BrowserAutomationWait }
  | { op: "get"; what: "url" | "title" | "text" | "html" | "links"; ref?: string; selector?: string }
  | { op: "tabs"; action: "list" | "new" | "switch" | "close"; tabId?: string };

/** 各操作的成功载荷。 */
export type BrowserAutomationData =
  | { kind: "attach"; tabId: string; url: string }
  /** pending=true：导航已放行但页面仍在加载（loadURL 预算内未 settle；不是失败）；reused=true：复用了已有同址标签（未重新加载）。 */
  | { kind: "navigate"; url: string; title: string; pending?: boolean; reused?: boolean; snapshotText?: string; refCount?: number; truncated?: boolean }
  | { kind: "snapshot"; text: string; refCount: number; truncated: boolean }
  | { kind: "handoff"; resumedBy: "user" | "url"; url: string; title: string; snapshotText?: string; refCount?: number; truncated?: boolean }
  /** Jev 观察：结构化的元素表（不回传给人看的文本格式），字节更省。 */
  | { kind: "jevObserve"; page: JevObservePage }
  | { kind: "jevAct"; description: string }
  | { kind: "jevReset" }
  | { kind: "click"; description: string }
  | { kind: "type"; description: string }
  | { kind: "press"; key: string }
  | { kind: "scroll"; description: string }
  | { kind: "select"; description: string }
  | { kind: "upload"; description: string }
  /**
   * inline：主进程拿到了字节并已落盘（relativePath/bytes/width/height/mime/filename）；
   * download：字节太大或取字节失败，已改走浏览器下载通道（下载结果由 notices 报）。
   */
  | { kind: "saveImage"; mode: "inline" | "download"; relativePath?: string; bytes?: number; width?: number; height?: number; mime?: string; filename?: string; source?: "data" | "blob" | "canvas" | "http" }
  /** totalChars/savedPath 只在结果超出单次返回上限时出现：value 是前 8000 字符预览。 */
  | { kind: "eval"; value: string; totalChars?: number; savedPath?: string }
  | { kind: "screenshot"; data: string; width: number; height: number; mimeType: "image/png" | "image/jpeg" }
  | { kind: "wait"; description: string }
  | { kind: "get"; value: string }
  | { kind: "tabs"; tabs: BrowserTabSummary[] };

/** 操作窗口内被动捕获的页面运行异常（未捕获 JS 错误或 HTTP 4xx/5xx 失败）。 */
export interface BrowserAutomationIssue {
  kind: "console" | "network";
  summary: string;
}

/** 操作执行后检测到的轻量页面变化（URL 跳转或标题变更），仅在确实变化时附带。 */
export interface BrowserAutomationPageChange {
  fromUrl?: string;
  toUrl?: string;
  title?: string;
}

export type BrowserAutomationResult =
  | {
    ok: true;
    data: BrowserAutomationData;
    notices?: BrowserAutomationNotice[];
    dialogs?: BrowserAutomationDialogNote[];
    issues?: BrowserAutomationIssue[];
    pageChange?: BrowserAutomationPageChange;
  }
  | {
    ok: false;
    error: string;
    dialogs?: BrowserAutomationDialogNote[];
    issues?: BrowserAutomationIssue[];
  };

/**
 * 自动化操作期间页面弹出的 JavaScript 对话框（alert/confirm/prompt/beforeunload）。
 * 弹窗会让该标签页的 JS 暂停等待应答，CDP 求值永远不 settle——控制器一律自动接受
 * 并把内容回传，模型才知道页面弹过什么（否则会在错误假设上继续决策）。
 */
export interface BrowserAutomationDialogNote {
  /** alert / confirm / prompt / beforeunload。 */
  type: string;
  message: string;
  /** 是否被自动接受（true）或取消（false）。 */
  accepted: boolean;
}

/**
 * 操作回执尾部的「待读通知」：操作本身成功、但控制器在旁路上收集到了需要
 * 告知模型的事实（下载被取消 / 已落盘）。由 utility 侧渲染成文本；为空时
 * 结果不带该字段（字节兼容）。
 */
export type BrowserAutomationNotice =
  | { kind: "download"; filename: string; url: string; saved: true; bytes?: number; relativePath?: string }
  | { kind: "download"; filename: string; url: string; saved: false; reason?: "limit" | "prepare-failed" | "interrupted"; limitReached?: boolean; relativePath?: string }
  | { kind: "takeover"; url: string; title?: string };

export interface BrowserTabSummary {
  id: string;
  url: string;
  title: string;
  /** 该标签页是否是发起方会话当前绑定的标签页。 */
  active: boolean;
}

/**
 * Jev 通路观察到的单个元素。`nodeId` 由页面侧 WeakMap 分配（同一真实 DOM 节点
 * 在同一文档里恒得同一个 id），因此它比 @eN 的索引稳定——但**不是跨导航的句柄**：
 * 导航即整表失效。执行前仍要重新校验连接性/可见性/状态/几何/遮挡。
 */
export interface JevObserveItem {
  nodeId: number;
  /**
   * 观察时的元素签名（页面侧同一函数生成，执行前重新计算并逐字节比对）。
   * 放在页面侧生成是因为主进程侧的另算必定与页面侧的字段/顺序漂移，
   * 而那会把「签名不等」变成假阳性（每次操作都报「页面已变化」）。
   */
  sig: string;
  /** 推导后的无障碍角色（button/link/textbox/combobox/checkbox/radio/option/…）。 */
  role: string;
  /** 可读名（aria-label → name → placeholder → alt → title → 文本，截断到 80 字符）。 */
  label: string;
  value?: string;
  checked?: boolean | null;
  selected?: boolean | null;
  expanded?: boolean | null;
  /** 可输入（textbox/searchbox/可编辑 combobox 且未只读）。 */
  editable?: boolean;
  /** `<select>` 的候选选项（不含当前已选中项）。 */
  options?: { index: string; label: string; value: string }[];
  /** 视口内可见但中心点被挡住时的遮挡者描述（仅前若干元素探测，其余为 null）。 */
  obstructedBy?: string | null;
  x: number;
  y: number;
}

/** Jev 通路的一帧页面观察。 */
export interface JevObservePage {
  url: string;
  title: string;
  pageText: string;
  /** 当前滚动位置与文档高度（决定是否提供 SCROLL_UP / SCROLL_DOWN）。 */
  scroll: {
    y: number;
    height: number;
    /** 视口高度（必要时工具层自行填；缺省视为不能向下滚动，宁可少给一个动作）。 */
    viewH?: number;
    /** 页面自己是否声明还能向下滚（只有真能滚才给 SCROLL_DOWN）。 */
    canDown?: boolean;
  };
  items: JevObserveItem[];
  /** 超出观察上限被丢弃的元素数（>0 时页面过大，决策可能不完整）。 */
  omitted?: number;
}

/** Jev 已决策的动作（只允许这四种 + 工具层的 WAIT/滚动，模型永不产出选择器）。 */
export type JevAction =
  | { kind: "click" }
  | { kind: "fill" }
  | { kind: "select"; optionIndex: number }
  | { kind: "press"; key: string };

/** 后台无感浏览器会话的实时摘要（供任务流抽屉与顶栏展示「查看/接管」入口）。 */
export interface BrowserBackgroundSessionInfo {
  sessionKey: string;
  tabId: string;
  url: string;
  title: string;
  automating?: string;
  /** 处于人工接管/等待操作状态时的提示语。 */
  handoffReason?: string;
  /** 用户当前是否已将该后台标签拉到主窗口侧边栏前台围观/接管。 */
  foreground: boolean;
}

/** 标签页生命周期推送：AI（或用户）创建/关闭标签页时通知渲染端同步预览面板。 */
export type BrowserTabsEvent =
  | { action: "created"; tabId: string; url: string; background?: boolean }
  | { action: "closed"; tabId: string }
  /** AI 会话开始操作某个标签页：渲染端自动展开预览面板并激活该标签（用户可见）。 */
  | { action: "automation-started"; tabId: string; reveal?: "force" | "when-hidden" }
  /** 活跃后台浏览器会话快照（变化时由主进程广播，渲染端据此展示「查看/接管」入口）。 */
  | { action: "background-sessions"; sessions: BrowserBackgroundSessionInfo[] };

/**
 * 离屏缩略图（design_export 回执附图，作品墙缩略图共用同一控制器）。utility 请求
 * main 用隐藏离屏窗口渲染一个本地 HTML 文件并截图，省掉 navigate→wait→screenshot
 * 的验证回路；请求经 RuntimeMessage["design-snapshot.request"] 上行、结果经
 * RuntimeCommand["design-snapshot.result"] 回传（与浏览器 RPC 同旁路语义）。
 */
export interface DesignSnapshotRequest {
  /** 待渲染 HTML 的绝对路径（design 导出产物，或作品入口）。与 url / imagePath 三选一。 */
  htmlPath?: string;
  /** 直接加载的 URL（server 作品页、或占位封面的 data: URL）。与 htmlPath / imagePath 三选一。 */
  url?: string;
  /** 直接读取并缩放的本地图片（显式封面 / 入口就是图片）。与 htmlPath / url 三选一。 */
  imagePath?: string;
  /** 画布 ∪ 顶层内容包围盒（exportBounds）：缩略视口按它适配缩放。 */
  contentWidth: number;
  contentHeight: number;
  /** 缺省落盘模式的工作区（saveBrowserScreenshot 写 .pidesktop/screenshots/）。 */
  workspace: string;
  /**
   * 指定目录时**改走该目录**直写 `<prefix>-<时间戳>.png`（作品墙缩略图），
   * 且 savedPath 返回**绝对路径**；不设时行为与 design_export 完全一致
   * （工作区相对路径 + 20 张保留策略）。
   */
  thumbDir?: string;
  /** 指定 thumbDir 时的文件名前缀，缺省 `gallery`。 */
  thumbPrefix?: string;
  /** 加载超时（ms），缺省 12s；外部资源多的页面可放宽。 */
  loadTimeoutMs?: number;
}

export type DesignSnapshotResult =
  | { ok: true; data: string; width: number; height: number; mimeType: "image/png"; /** 有 thumbDir 时是绝对路径，否则工作区相对路径。 */ savedPath: string }
  | { ok: false; error: string };

/** 浏览器自动化总开关；缺省视为启用（settings.browser?.enabled !== false）。 */
export interface BrowserSettings {
  enabled: boolean;
  /**
   * 人工（用户在预览面板里手动点）下载的默认保存目录；缺省 = 系统下载目录。
   * 只对人工下载生效——AI 自动化标签页的下载仍固定落 `<工作区>/.pidesktop/downloads/`。
   */
  downloadDir?: string;
  /** 人工下载是否每次弹出保存/另存为决策卡片；缺省视为 true。 */
  downloadAsk?: boolean;
}

/**
 * Jev（TypeSafe）快速决策通路的实验性配置。
 *
 * 语义与 browser/ssh/computer 三个总闸**刻意相反**：缺省 = 关闭。原因是它是
 * 增强选项——大多数部署（内网）碰不到 api.typesafe.ai，开启只会白付一份工具
 * 描述的前缀成本；用户必须在设置里显式打开并填好密钥才能拿到 browser_jev_run。
 *
 * TypeSafe 密钥不进本结构（走 credentials.json 的 safeStorage 通道，provider
 * apiKey 同款纪律）；渲染端只通过 bootstrap 的 jevKeyConfigured 布尔值知道
 * 「是否已保存」。
 */
/** Jev 通路的缺省端点/模型/步数上限（单一来源：settings 归一化与工具层都从这里取）。 */
export const JEV_DEFAULT_BASE_URL = "https://api.typesafe.ai/v1";
export const JEV_DEFAULT_MODEL = "jev-latest";
export const JEV_DEFAULT_MAX_STEPS = 30;
export const JEV_MAX_STEPS_LIMIT = 100;

export interface JevSettings {
  /** 缺省 false：未显式开启时不注入 browser_jev_run，也不读任何密钥。 */
  enabled: boolean;
  /** TypeSafe 兼容端点（含 /v1）。默认官方；可填自建网关，内网离线部署的唯一入口。 */
  baseUrl: string;
  /** Jev 模型名，默认 jev-latest（可 pin 版本）。 */
  model: string;
  /** TYPE_TEXT 写字段值用的已配置模型（Jev 只做选择，不生成文本）。 */
  textProvider: string;
  textModel: string;
  /** 单次 browser_jev_run 的动作步数上限（1–100，默认 30）。 */
  maxSteps: number;
  /** 自动驾驶：false 时走完一步就把控制权交回主模型（默认 true）。 */
  autoPilot?: boolean;
}

/** 电脑控制（computer_* 桌面窗口控制）总闸；缺省视为启用（settings.computer?.enabled !== false）。
 *  与 browser 的关键差别：browser_* 常驻激活、execute 实时判断；computer_* 的五个
 *  定义实测 ≈580 tokens/请求，仅在本会话开了电脑控制模式时才注入活动工具集
 *  （session.computerMode / 会话级状态文件），本总闸关闭时任何会话都不注入。 */
export interface ComputerSettings {
  enabled: boolean;
  /** 后台窗口实时画中画预览（缺省开启；纯本地 UI 预览，不进模型上下文、零 Token 消耗）。 */
  livePreview?: boolean;
  /** 代码编排模式：在电脑控制会话额外注入 `computer_run_code` 持久 JS 编排工具（缺省关闭）。 */
  codeMode?: boolean;
  /** Grounding VLM 视觉坐标路由：无 UIA 且无文字的纯图标/Canvas 借视觉模型返回 0..999 坐标（缺省关闭）。 */
  groundingVlm?: boolean;
}

/** 后台窗口实时画中画（App Cast）单帧载荷（utility → renderer，不进模型上下文）。 */
export interface ComputerPreviewFrame {
  sessionId: string;
  hwnd: number;
  title: string;
  appName: string;
  mode: "background" | "system";
  actionLabel?: string;
  /** 最近操作在客户区内的 0..999 归一化坐标（用于绘制虚拟指针与点击涟漪）。 */
  point?: [number, number];
  width: number;
  height: number;
  imageDataUrl: string;
  updatedAt: number;
}

/** 桌面控制权限卡携带的目标应用身份（由原生 desktop-helper `resolve_app` 解析）。 */
export interface ComputerAppSubject {
  /** 规范化应用键（AUMID 或小写 exe 路径；`pid:` 临时键不可持久化）。 */
  appId: string;
  /** 应用展示名（如「记事本」「微信」「计算器」）。 */
  appName: string;
  /** 可执行文件路径（Win32 应用有值；UWP/MSIX 应用可能为空）。 */
  exePath?: string;
  /** 当前目标窗口标题（可选，便于用户核对具体窗口）。 */
  windowTitle?: string;
  /** 应用图标（48×48 PNG data URL，提取失败时省略）。 */
  iconDataUrl?: string;
  /** 是否允许跨会话持久化授权（`pid:` 等临时标识为 false）。 */
  persistable: boolean;
}

export type ComputerAppGrantDecision = "allow" | "deny";

/** 持久化在 `<agentDir>/computer-app-grants.json` 的单条应用级授权记录。 */
export interface ComputerAppGrant {
  appId: string;
  appName: string;
  exePath?: string;
  decision: ComputerAppGrantDecision;
  iconDataUrl?: string;
  updatedAt: number;
}

// —— 作品（Gallery）——
// 作品清单是**全局跨工作区**的（一份池子，换工作区也在），落
// `<agentDir>/pidesktop-gallery/gallery.json`，缩略图在同目录 thumbs/。
// 运行一律走内置浏览器 + 本地静态服务（单文件/多文件/服务型统一心智）；
// 数据模型与纯函数在 shared/gallery.ts，渲染端与主进程共用同一套判定。
// 命名同 automation：**下划线工具名**（gallery_publish），命令用点号。
import type { GalleryApp as GalleryAppModel, GalleryAppSource, GalleryCapability, GalleryDataClearResult, GalleryDataResult, GalleryDraft as GalleryDraftModel, GalleryPackageMeta, GalleryPanelOptions, GalleryServiceFailure, GalleryServiceRecord, GalleryServiceStartRequest, GalleryServiceStartResult, GallerySetupRuntime, GallerySetupStatus, GalleryWorkSetup } from "./gallery.js";
import type { GalleryExportOptions, GalleryExportPreview, GalleryExportResult, GalleryExportRootMode, GalleryForkResult, GalleryImportCommitOptions, GalleryImportCommitResult, GalleryImportInspectResult, GalleryPackageProgress, GalleryPackageProgressStage, GallerySetupRunResult, GalleryWorkManifest } from "./gallery-package.js";
import type { GalleryMarketCommand, GalleryMarketPingInfo, GalleryMarketQuery, GalleryMarketResult, GalleryMarketSettings, GalleryMarketSort, GalleryMarketVersion, GalleryMarketWork, GalleryMarketWorkDetail } from "./gallery-market.js";
import type { CustomThemeMarketMeta, ThemeMarketCommand, ThemeMarketInstallOutcome, ThemeMarketModeFilter, ThemeMarketModePalette, ThemeMarketPalettePair, ThemeMarketPingInfo, ThemeMarketPublishMeta, ThemeMarketQuery, ThemeMarketResult, ThemeMarketSettings, ThemeMarketSort, ThemeMarketTheme, ThemeMarketThemeDetail, ThemeMarketVersion } from "./theme-market.js";
export type { GalleryApp, GalleryAppSource, GalleryCapability, GalleryDraft, GalleryKind, GalleryPackageMeta, GalleryPanelOptions, GalleryRunMode, GalleryRunTarget, GalleryServiceRecord, GalleryServiceStartRequest, GalleryServiceStartResult, GalleryServiceStatus, GallerySetupRuntime, GallerySetupStatus, GalleryWorkSetup } from "./gallery.js";
export type { GalleryExportOptions, GalleryExportPreview, GalleryExportResult, GalleryExportRootMode, GalleryForkResult, GalleryImportCommitOptions, GalleryImportCommitResult, GalleryImportConflict, GalleryImportConflictMode, GalleryImportInspectResult, GalleryImportSecurityLevel, GalleryPackageProgress, GalleryPackageProgressStage, GallerySetupRunResult, GalleryWorkManifest } from "./gallery-package.js";
export type { GalleryMarketCommand, GalleryMarketPingInfo, GalleryMarketQuery, GalleryMarketResult, GalleryMarketSettings, GalleryMarketSort, GalleryMarketVersion, GalleryMarketWork, GalleryMarketWorkDetail } from "./gallery-market.js";
export type { CustomThemeMarketMeta, ThemeMarketCommand, ThemeMarketInstallOutcome, ThemeMarketModeFilter, ThemeMarketModePalette, ThemeMarketPalettePair, ThemeMarketPingInfo, ThemeMarketPublishMeta, ThemeMarketQuery, ThemeMarketResult, ThemeMarketSettings, ThemeMarketSort, ThemeMarketTheme, ThemeMarketThemeDetail, ThemeMarketVersion } from "./theme-market.js";
import type { PanelAiRequest, PanelAiStreamEvent, PanelMemoryRequest, PanelPushRecord, PanelPushSnapshot, PanelSessionDispatchRequest } from "./panel.js";
export type { PanelAiRequest, PanelAiStreamEvent, PanelMemoryRequest, PanelPushRecord, PanelPushSnapshot, PanelSessionDispatchRequest } from "./panel.js";

/**
 * 服务型作品「运行」的探测/等待回执（gallery:await-service）。
 *
 * `timeoutMs: 0` = 单次探测（「服务现在跑着吗」）。等「服务就绪」本身现在由主进程的
 * 后台进程管理器负责（gallery:service-start 一次性等到结果），这条通道只剩探活。
 */
export interface GalleryServiceProbe extends GalleryServiceFailure {
  ok: boolean;
}

// —— 面板作品的状态端点（kind = "panel"）——
// 面板 HTML 由 loopback 静态服务托管，相对路径 fetch 一个只读状态 JSON 就有数据
// （端点名与白名单动作在 shared/panel.ts）。这份投影只包含「用户看得懂的执行状态」：
// 谁在跑、跑什么工具、todo 到哪一步——不含消息正文与工具输出（面板是概览，不是聊天窗口）。

/** 面板里「正在执行」的工具（executions 中 status === "running" 的那些）。 */
export interface PanelSessionTool {
  id: string;
  name: string;
  startedAt: number;
}

/** 一个 live 会话的执行状态投影（utility 侧从 SessionRuntimeRecord 组装）。 */
export interface PanelSessionLive {
  sessionId: string;
  title: string;
  workspace: string;
  busy: boolean;
  /** 人类可读的当前状态文案（record.status，如「正在读取文件」）。 */
  status: string;
  runStatus?: SessionRunStatus;
  /** 本轮开始时间（TurnTiming.startedAt）；空闲会话缺省。 */
  startedAt?: number;
  /** 正在执行的工具（可能有多个并行）。 */
  currentTools: PanelSessionTool[];
  /** 最近结束的一个工具（让面板在空闲时仍有「刚做了什么」的上下文）。 */
  lastTool?: { name: string; status: ToolExecution["status"]; completedAt?: number };
  todos: Todo[];
  todoSummary: { total: number; completed: number; inProgress: number };
  updatedAt: number;
}

/** 面板端点的完整响应体（GET）。 */
export interface PanelStatePayload {
  generatedAt: number;
  /** 当前激活（聚焦）会话；面板据此把「你正在看的那个」标出来。 */
  activeSessionId?: string;
  app: { version?: string; agentName?: string; workspace?: string };
  /** 全部会话（main 已有的会话列表，带 runStatus）；含非 live 的历史话题。 */
  sessions: SessionSummary[];
  /** 只有 live 会话才有执行明细。 */
  live: PanelSessionLive[];
  /** 当前等待用户审批的权限请求数（桌宠/抽屉可据此主动提醒）。 */
  pendingPermissions?: number;
  /** 当前等待用户作答的提问数。 */
  pendingQuestions?: number;
}

/**
 * User terminal (PTY) hosted in the main process, rendered with xterm.js in a
 * preview tab. Input/output are UTF-8 strings; `create` reconnects to an
 * existing terminal and replays its scrollback instead of spawning a new one.
 */
export type TerminalCommand =
  /**
   * initialCommand：新建 PTY 时直接执行的命令（服务型作品「运行」用）。
   * **只在真的新建进程时执行一次**：标签切回/重连会复用同一个 PTY，若每次都重
   * 打一遍命令，用户会莫名其妙多起一个 dev server（端口冲突）。
   */
  | { type: "create"; terminalId: string; cwd?: string; cols: number; rows: number; shell?: string; initialCommand?: string }
  | { type: "input"; terminalId: string; data: string }
  | { type: "resize"; terminalId: string; cols: number; rows: number }
  | { type: "kill"; terminalId: string };

export type TerminalEventData =
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; exitCode?: number }
  | { type: "error"; terminalId: string; message: string };

/** SSH 主机分组（面板内组织用；主机经 groupId 归属，删除分组只把主机回落到未分组）。 */
export interface SshGroupSummary {
  id: string;
  name: string;
}

/**
 * SSH 远程终端。主机清单持久化在主进程（密码经 safeStorage 加密，永不回传
 * 渲染端）；连接是 ssh2 的 shell channel（远端 PTY），与本地 PTY 终端同一套
 * data/scrollback/flush 通道形状。AI 通过 SshAutomationRequest 操作同一条
 * 连接，命令写入 shell 流后由远端回显，人工与 AI 共享同一个窗口。
 */
/** SSH 认证方式：缺省为密码登录（向后兼容旧配置）。 */
export type SshAuthType = "password" | "privateKey" | "agent";

export interface SshHostSummary {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  /** 所属分组；缺省 = 未分组。 */
  groupId?: string;
  /** 认证方式；缺省视为 "password"。 */
  authType?: SshAuthType;
  /** 私钥文件路径（仅 authType === "privateKey" 时有效，支持 ~ 展开）。 */
  privateKeyPath?: string;
  /** 是否已保存密码或私钥口令（编辑表单据此显示「留空=不修改」）。 */
  hasPassword: boolean;
  /** 密码以明文降级存储（safeStorage 不可用），UI 需警告。 */
  credentialInsecure?: boolean;
}

/** 
 * 主机连接测试结果（面板「测试」按钮）：`ok` 时给出耗时的整数毫秒。
 *
 * 语义：
 * - 该主机**已有连接** → 只测一次 `echo ok` 的往返（`roundTripMs`，打字回显的
 *   近似值），不重连、不断开用户正在用的终端；
 * - 没有连接 → 新建一条临时连接，先量建连（TCP + 密钥交换 + 认证，`connectMs`），
 *   再量同一连接上的一次往返；测完立即断开。
 * - `needsPassword`：主机没有落库密码、本次运行也没有输入过——测试需要凭据，提示
 *   用户先在终端连接一次。
 */
export interface SshHostTestResult {
  hostId: string;
  ok: boolean;
  /** 建连耗时（ms）；复用已有连接时缺省。 */
  connectMs?: number;
  /** 一次 `echo ok` 的往返耗时（ms）——越接近打字回显延迟。 */
  roundTripMs?: number;
  error?: string;
  /** 没有可用密码，无法测试。 */
  needsPassword?: boolean;
}

/** 主机保存草稿：id 缺省=新建；密码/私钥口令单独传（留空=保留原值）。 */
export interface SshHostDraft {
  id?: string;
  name: string;
  host: string;
  port?: number;
  username: string;
  /** 归属分组；缺省/无效 = 未分组。 */
  groupId?: string;
  /** 认证方式；缺省视为 "password"。 */
  authType?: SshAuthType;
  /** 私钥文件路径（authType === "privateKey" 时必填，支持 ~ 展开）。 */
  privateKeyPath?: string;
}

/**
 * 远端 SFTP 目录条目。大小与修改时间在**主进程**格式化为可直接渲染的文本
 * （单一真源，渲染端不再重复实现格式化；也便于纯函数单测）。
 */
export interface SshRemoteEntry {
  name: string;
  kind: "file" | "directory" | "link" | "other";
  /** 字节数；目录为 0。 */
  size: number;
  /** 人类可读大小（目录显示 "-"）。 */
  sizeText: string;
  /** 人类可读修改时间；未知为空串。 */
  mtimeText: string;
  /** 修改时间毫秒时间戳（未知为 0）。 */
  mtimeMs: number;
  /** 人类可读 POSIX 权限串（如 `drwxr-xr-x`）；服务端未提供 mode 时缺省。 */
  permissions?: string;
}

export type SshCommand =
  /**
   * 发起连接。`password`/`rememberPassword` 只在「主机没有可用密码」时由渲染端的
   * 密码卡补传（用户输入后拿同一 terminalId 重发同一条 connect）：主进程据此继续
   * 连接，`rememberPassword` 为 true 时经 safeStorage 加密落库。密码方向永远只有
   * 渲染端 → 主进程这一条，主进程不回传任何明文。
   */
  | { type: "connect"; terminalId: string; hostId: string; cols: number; rows: number; trustFingerprint?: boolean; password?: string; rememberPassword?: boolean }
  | { type: "input"; terminalId: string; data: string }
  | { type: "resize"; terminalId: string; cols: number; rows: number }
  | { type: "kill"; terminalId: string }
  | { type: "host.save"; host: SshHostDraft; password?: string }
  | { type: "host.delete"; hostId: string }
  /** 连接测试 + 往返测速（见 SshHostTestResult 的语义）。 */
  | { type: "host.test"; hostId: string }
  /** 清除指定主机的已记录服务器指纹（服务器重装/更换密钥后恢复连接用）。 */
  | { type: "host.reset-fingerprint"; hostId: string }
  | { type: "group.save"; group: { id?: string; name: string } }
  | { type: "group.delete"; groupId: string }
  | { type: "hosts" }
  // ——— SFTP 文件传输（人工，渲染端发起）———
  /** 列远端目录；path 缺省=远端 home。 */
  | { type: "sftp.list"; terminalId: string; path?: string }
  /** 上传本地文件到远端目录（localPaths 为绝对路径，来自系统文件对话框）。 */
  | { type: "sftp.upload"; terminalId: string; transferId: string; remoteDir: string; localPaths: string[] }
  /**
   * 下载远端文件到工作区。传 **workspace** 而非目标目录：落盘位置由主进程按
   * 统一下载策略（`downloadDirFor` → `.pidesktop/downloads/`）推导，与浏览器
   * 下载同一落点，渲染端不得自行指定磁盘路径。
   */
  | { type: "sftp.download"; terminalId: string; transferId: string; remotePaths: string[]; workspace: string }
  /** 取消在途传输（清理半成品）。 */
  | { type: "sftp.cancel"; terminalId: string; transferId: string }
  /** 在远端新建目录。 */
  | { type: "sftp.mkdir"; terminalId: string; path: string }
  /** 在远端新建空白文件（独占创建，绝不覆盖已有文件）。 */
  | { type: "sftp.create-file"; terminalId: string; path: string }
  /** 远端文件或目录重命名/移动。 */
  | { type: "sftp.rename"; terminalId: string; from: string; to: string }
  /** 删除远端文件或目录（目录递归删除，符号链接仅移除链接本身；禁止删除根目录 `/`）。 */
  | { type: "sftp.delete"; terminalId: string; paths: string[] }
  /** 读取远端文本文件内容（在线编辑用；带体积上限与二进制检测）。 */
  | { type: "sftp.read-text"; terminalId: string; path: string }
  /** 原位写回远端文本文件（在线编辑保存用；支持保存前冲突检测与强制覆盖）。 */
  | {
      type: "sftp.write-text";
      terminalId: string;
      path: string;
      content: string;
      eol?: "lf" | "crlf";
      expectedMtimeMs?: number;
      expectedSize?: number;
      force?: boolean;
    }
  // ——— 后台排障（triage）———
  // 与交互终端完全隔离：主进程另开**临时非 PTY exec 通道**（复用同一主机库凭据、
  // 连接参数与已知指纹；缺凭据/未信任指纹一律 fail closed，绝不 reveal 终端标签）。
  // 状态更新不推事件，由面板可见时短轮询 triage.list / triage.detail 拉取。
  // 命令与结果形状在 shared/ssh-triage.ts（与检查项、卡片类型同处一个模块）。
  | SshTriageCommand
  // ——— 批量执行（ssh.batch.*）———
  // 同样是后台短连接（每台 Client → exec → 关闭，绝不开终端标签、不入
  // SSH_MAX_CONNECTIONS 那条交互连接上限），但**会推事件**：进度帧经
  // `ssh:batch-progress` 增量推给渲染端（payload 只含行摘要、不含输出正文），
  // 状态栏因此无需短轮询。形状在 shared/ssh-batch.ts。
  | SshBatchCommand;

export type SshCommandResult =
  | { kind: "hosts"; hosts: SshHostSummary[]; groups: SshGroupSummary[]; connectedHostIds: string[] }
  | { kind: "host-saved"; host: SshHostSummary }
  | { kind: "host-deleted" }
  | { kind: "host-tested"; result: SshHostTestResult }
  | { kind: "fingerprint-reset"; removed: boolean }
  | { kind: "group-saved"; group: SshGroupSummary }
  | { kind: "group-deleted" }
  /** 连接已异步发起（结果经 SshEventData 事件：fingerprint / status / error）。 */
  | { kind: "connect" }
  /** 远端目录列表（sftp.list 的同步返回；传输进度走 transfer 事件）。 */
  | { kind: "sftp-listing"; path: string; /** 远端 home（面包屑「主目录」用）；解析失败时缺省。 */ home?: string; entries: SshRemoteEntry[] }
  /** 远端文本文件读取结果（sftp.read-text）。 */
  | { kind: "sftp-text"; path: string; content: string; size: number; mtimeMs: number; permissions?: string; eol: "lf" | "crlf" }
  /** 远端文本文件保存结果（sftp.write-text 成功）。 */
  | { kind: "sftp-text-saved"; path: string; size: number; mtimeMs: number; permissions?: string }
  /** 远端文本文件保存冲突（打开后远端被外部修改，等待用户决定覆盖或重载）。 */
  | { kind: "sftp-text-conflict"; path: string; remoteSize: number; remoteMtimeMs: number }
  // ——— 后台排障（triage）———
  | SshTriageCommandResult
  // ——— 批量执行（ssh.batch.*）———
  | SshBatchCommandResult
  | { kind: "void" };

export type SshEventData =
  | { type: "data"; terminalId: string; data: string }
  | { type: "status"; terminalId: string; status: "connecting" | "connected" | "closed"; detail?: string }
  | { type: "error"; terminalId: string; message: string }
  /** TOFU 探测：hostVerifier 在异步握手中拿到指纹后推送给渲染端显示确认卡（ssh2 的 connect() 返回时握手尚未发生，指纹不可能随命令返回值带回）。 */
  | { type: "fingerprint"; terminalId: string; fingerprint: string }
  /**
   * 主机没有可用密码，需要用户在界面上输入一次：reason "missing" = 从未保存、
   * 也没有本次运行的临时密码；"auth-failed" = 服务器拒绝了密码认证（密码错、
   * 或该服务器不接受密码登录），内存里的临时密码已被丢弃。渲染端据此弹密码卡，
   * 用户提交后用同一 terminalId 重发带 password 的 connect；取消则不发。
   * 两种来源都会推这条事件：人工面板点「连接」，以及 AI 的 ssh_connect（后者顺带
   * reveal 出终端标签，所以卡片一定有地方显示）。
   */
  | { type: "password-required"; terminalId: string; hostId: string; hostName: string; host: string; port: number; username: string; reason: "missing" | "auth-failed"; /** 勾「记住密码」会以明文降级落盘（safeStorage 不可用）；卡片据此改文案。 */ credentialInsecure?: boolean; detail?: string }
  /**
   * SFTP 传输进度/终态。人工传输由渲染端按 transferId 关联；终态（done /
   * error / cancelled）之后不再有该 transferId 的事件。
   */
  | {
      type: "transfer";
      terminalId: string;
      transferId: string;
      direction: "upload" | "download";
      /** 展示名（文件名）。 */
      name: string;
      state: "running" | "done" | "error" | "cancelled";
      transferred: number;
      /** 总字节数；未知（stat 失败但有内容）为 0。 */
      total: number;
      error?: string;
      /** done 且 direction=download：工作区相对路径（可直接 read）。 */
      relativePath?: string;
    };

/** AI 发起的连接：主进程推事件让渲染端自动开 tab（命令回显对用户可见）。 */
export interface SshRevealEvent {
  terminalId: string;
  hostId: string;
  hostName: string;
}

/** AI 侧 SSH 操作（utility → main RPC，与 browser-automation 同旁路语义）。 */
export type SshAutomationRequest =
  | { op: "hosts" }
  // 密码只在设置开了 settings.ssh.allowAiPassword 时才允许带（utility 侧门禁 + 主进程
  // 二次校验）：带了就等于「AI 替用户在密码卡输入」，主进程按密码卡同一条优先级
  // （本次传入 > 本次运行缓存 > 落库）使用；rememberPassword 让主进程在握手成功后
  // 加密落库。认证被拒时该请求**快速失败**（不静默等 90 秒输入预算），密码卡留给用户。
  | { op: "connect"; host: string; password?: string; rememberPassword?: boolean }
  | { op: "exec"; command: string; timeoutMs?: number }
  | { op: "write"; data: string }
  | { op: "read"; tailChars?: number }
  | { op: "close" }
  // ——— SFTP 文件传输（AI）。localPath / localDir 为**绝对路径**：工作区边界
  // 由 utility 侧（知道 recordWorkspace）先行解析校验，主进程只负责传输。
  | { op: "upload"; localPath: string; remoteDir: string; remoteName?: string; timeoutMs?: number }
  | { op: "download"; remotePath: string; localDir: string; timeoutMs?: number }
  // ——— 指纹与主机配置（AI）。指纹信任只认「本次握手探测到的那份」：主进程
  // 按 hostKey 记 pending，工具只能消费它，不能凭空写库（见 SshConnectionManager）。
  // fingerprint 可选：传了就必须与 pending 一致，用于防 AI 手抄出错。
  | { op: "trust-host"; host: string; fingerprint?: string }
  // host-save **不带密码**：新主机建好后连接时由用户在密码卡输入（避免明文密码
  // 进入 AI 会话记录）。allowAiPassword 只放开 connect 这一个入口，host-save /
  // host-import 在任何设置下都不接受密码。groupName 按名称解析，**不存在会自动创建**（2026-10-14
  // 批量导入落地时放开了原来的「未知分组报错」）；target 给定时是「编辑既有主机」
  // （名称或 id，由主进程 findHost 解析），缺省 = 新建。
  | { op: "host-save"; draft: { name: string; host: string; username: string; port?: number; groupName?: string }; target?: string }
  | { op: "host-delete"; host: string }
  // ——— 批量导入与分组管理（AI，2026-10-14）。导入按主机名 upsert、分组名
  // 大小写不敏感匹配（命中复用、未命中创建），单条失败不中断整批，单次上限
  // 由 HOST_IMPORT_LIMIT 把关，仍不带任何密码。
  | { op: "host-import"; hosts: Array<{ name: string; host: string; username: string; port?: number; groupName?: string }> }
  | { op: "group-save"; group: { name: string }; target?: string }
  | { op: "group-delete"; group: string }
  // ——— 批量执行（AI，2026-12）：后台短连接跑同一条命令，每台独立超时与输出。
  // hostIds / groupIds 可同时给（并集去重），分组由主进程展开成快照。立即返回批次
  // 摘要；waitMs 给定时最多等这么久再返回（等到了就是终态，没等到就带着进度返回，
  // 再用 batch-status 轮询）。危险命令（detectDangerousCommands 命中）必须在
  // confirmDangerous 里显式确认——缺失即拒绝，与渲染端的确认框同一道拦。
  | {
      op: "batch-exec";
      hostIds?: string[];
      groupIds?: string[];
      command: string;
      timeoutMs?: number;
      concurrency?: number;
      waitMs?: number;
      confirmDangerous?: boolean;
    }
  /** 批次状态/结果（waitMs 给定时最多等这么久；hostId 给定时带回该台输出正文）。 */
  | { op: "batch-status"; batchId: string; hostId?: string; waitMs?: number }
  /** 取消运行中的批量执行批次（中断在途命令，未开始的标未执行）。 */
  | { op: "batch-cancel"; batchId: string };

export interface SshConnectionInfo {
  terminalId: string;
  hostId: string;
  hostName: string;
  host: string;
  username: string;
}

export type SshAutomationData =
  | { kind: "hosts"; hosts: SshHostSummary[]; groups: SshGroupSummary[]; connections: SshConnectionInfo[] }
  | { kind: "connect"; connection: SshConnectionInfo }
  | { kind: "exec"; output: string; exitCode: number | null; timedOut?: boolean }
  | { kind: "write"; written: number }
  | { kind: "read"; text: string; totalChars: number }
  | { kind: "close"; closed: boolean }
  /** 上传完成：远端最终路径（同名冲突时为递增后的名字）+ 字节数。
   *  note：降级完成的说明（远端字节数已核对一致、但最后一个传输确认没收到）。 */
  | { kind: "upload"; remotePath: string; name: string; bytes: number; note?: string }
  /** 下载完成：本地绝对路径 + 字节数。工作区相对路径由 utility 侧（知道工作区）
   *  用 workspaceRelativeAttachment 计算后写进回执——主进程不掌握工作区，不自造相对路径。 */
  | { kind: "download"; localPath: string; name: string; bytes: number }
  /** 指纹已信任：alreadyTrusted=true 表示该主机指纹本来就在库里（幂等调用）。 */
  | { kind: "trust-host"; hostName: string; host: string; fingerprint: string; alreadyTrusted: boolean }
  /** 主机已保存（新建或更新）；host.hasPassword 反映密码是否已存在（本工具从不写密码）。 */
  | { kind: "host-saved"; host: SshHostSummary }
  | { kind: "host-deleted"; hostName: string }
  /** 批量导入结果（逐条）：failed 里的条目**没有落库**，其余全部成功。 */
  | { kind: "host-imported"; total: number; created: number; updated: number; groupsCreated: string[]; failed: Array<{ index: number; name: string; error: string }> }
  | { kind: "group-saved"; group: SshGroupSummary; created: boolean }
  | { kind: "group-deleted"; groupName: string; movedHosts: number }
  /** 批量执行已建立（或已等到终态）：进度帧与结果形状在 shared/ssh-batch.ts。 */
  | { kind: "batch-exec"; batch: SshBatchSummary }
  /** 批次状态；hostId 给定时带该台的 stdout/stderr。 */
  | { kind: "batch-status"; detail: SshBatchDetail }
  /** 批次已取消后的摘要。 */
  | { kind: "batch-cancel"; batch: SshBatchSummary };

export type SshAutomationResult =
  | { ok: true; data: SshAutomationData }
  | { ok: false; error: string };

/** SSH 能力总闸（含 AI 工具），语义与 checkpoint/memory 相同：缺省视为启用。 */
export interface SshSettings {
  enabled?: boolean;
  /**
   * 首次连接自动信任服务器指纹（TOFU 免确认卡）：缺省 false。
   *
   * 开启后**人工面板与 AI 触发的连接一视同仁**——遇到未记录的指纹直接记录并放行，
   * 不再显示确认卡。代价是放弃「人工比对指纹」这一步；指纹一旦记录，之后发生变化
   * 仍然拒绝连接（防中间人）。`normalizeSsh` 是唯一读入口，漏读即「保存后重启即丢」。
   */
  autoTrustFingerprint?: boolean;
  /**
   * 允许 AI 直接提供 SSH 密码（缺省 false）：开启后 `ssh_connect` 可带 password /
   * rememberPassword，等于替用户在密码卡里输入；关闭时带了 password 直接报错。
   *
   * 默认关闭的理由：密码会随工具参数留在会话记录里（模型必须拿到它才能传），
   * 而「AI 永不写密码」是 2026-10-14 拍板的产品口径。这是用户可自行开启的口子，
   * 与 autoTrustFingerprint 一样由 `normalizeSsh` 唯一读入。
   */
  allowAiPassword?: boolean;
}

/**
 * Execution state of a session, shown as a sidebar dot. "running" is live
 * state; "completed"/"failed" are unseen-outcome notifications that clear as
 * soon as the session is opened (the result is then visible in the chat).
 */
export type SessionRunStatus = "running" | "completed" | "failed" | "aborted";

/**
 * 回合终态（runStatus 去掉 running）：一个回合必然以三者之一结束。
 * 侧栏「已完成」分区按它给状态点着色（成功绿 / 失败红 / 中止灰）。
 */
export type SessionTerminalStatus = Exclude<SessionRunStatus, "running">;

/**
 * 会话来源标记。两种：自动化后台运行（列表默认隐藏，由任务面板回看）与
 * IM 通道会话（列表**可见**，标题写 `<通道名> · <对方标识>`——自定义通道用 label，
 * 飞书用「飞书」；用户可自行改名，通道改名也只影响之后新建的话题）。
 *
 * 写入方式：会话创建时通过 Pi 的 `appendCustomEntry` 落一条 custom entry
 * （`SESSION_ORIGIN_CUSTOM_TYPE`），摘要缓存解析后投影到 SessionSummary.origin；
 * 不要靠标题前缀作为唯一依据（用户可重命名）。
 */
export type SessionOrigin =
  | {
    kind: "automation";
    /** 产生该会话的任务 id（「返回任务」与运行记录关联的稳定键）。 */
    taskId: string;
    /** 创建时的任务名快照（任务删除后仍可展示）。 */
    taskName?: string;
    /** 运行记录 id（可选；记录在运行结束时才生成，故新会话创建时通常没有）。 */
    runId?: string;
  }
  | {
    kind: "im";
    /** 通道实例 id（ImChannelConfig.id）。 */
    channelId: string;
    /** 稳定会话键 `feishu:<channelId>:p2p:<open_id>`（绑定表的主键）。 */
    sessionKey: string;
    /** 对端 open_id。 */
    peerId: string;
    /** 展示名（平台没给显示名时缺省）。 */
    displayName?: string;
  }
  | {
    kind: "personal";
    /** 区分当前/过往主线（main）与独立临时支线（side）；旧记录省略按主线历史处理。 */
    role?: "main" | "side";
    /** 支线若为专职助手深聊，记录目标助手 id。 */
    directAgentId?: string;
  };

export type SessionForkMode = "after-assistant" | "before-user";

export interface SessionForkInfo {
  parentSessionId: string;
  parentSessionPath: string;
  parentTitle?: string;
  fromTurnIndex?: number;
  mode: SessionForkMode;
  forkedAt: number;
}

export interface SessionSummary {
  id: string;
  path: string;
  workspace: string;
  /** 创建该会话的助手 id（跨助手列表的徽标来源；显示名由渲染端用 settings.agents 解析）。 */
  agentId: string;
  /** 会话来源（自动化后台运行）；缺省 = 用户主动创建的普通会话。 */
  origin?: SessionOrigin;
  /** 分支溯源元数据（从另一条会话的任意节点非破坏性分叉创建）。 */
  fork?: SessionForkInfo;
  /** 仅当会话所属工作区目录不存在/不是目录时提供（列表显示「目录不存在」）。 */
  workspaceMissing?: boolean;
  title: string;
  modifiedAt: number;
  messageCount: number;
  pinned?: boolean;
  /**
   * 归档（软归档）：会话仍留在磁盘原处，只是默认不出现在话题列表。
   * 每轮由 refreshSessions 从 settings.archivedSessionPaths 计算，不落进会话文件
   * ⇒ 不改变 mtime/size，摘要缓存不受影响。
   */
  archived?: boolean;
  /** Present only for live sessions; terminal dots clear once viewed. */
  runStatus?: SessionRunStatus;
  /**
   * 最近一次回合**结束**的时刻（ms；成功/失败/中止都记）。
   *
   * 与 runStatus 的分工：runStatus 是纯运行时状态（磁盘摘要不带它 ⇒ 重启即丢，
   * activate 还会把终态清成 undefined「看过即已读」）；completedAt 由主进程
   * 持久化在 `<agentDir>/pidesktop-recent-completions.json`，跨重启保留、点开不
   * 清空。侧栏顶部「已完成」分区据此跨工作区找回刚做完的会话（2026-11-13）。
   */
  completedAt?: number;
  /** 上述回合的结局；无 completedAt 时缺省。 */
  completedOutcome?: SessionTerminalStatus;
}

/**
 * 会话全文检索的一条命中。
 *
 * 身份用 `timestamp + role` 而不是 uuid：扫描端解析 JSONL 时无法复刻渲染端的
 * 消息下标（会因过滤/压缩重排而变），而时间戳与角色在两侧同源；打开会话后由
 * 渲染端在该会话的消息里找到第一条同时间戳同角色的消息并钉住滚动。
 */
export interface SessionSearchHit {
  sessionId: string;
  path: string;
  title: string;
  workspace: string;
  /** 会话归属助手（渲染端用 settings.agents 解析显示名）。 */
  agentId: string;
  archived?: boolean;
  /** 会话最后活动时间（排序用）。 */
  modifiedAt: number;
  /** 命中消息的时间戳。 */
  timestamp: number;
  role: "user" | "assistant";
  /** 命中位置附近的片段（已压缩空白与换行）。 */
  snippet: string;
  score: number;
}

/**
 * A workspace the user opened recently, tracked independently of sessions so
 * freshly created (still empty) workspaces show up in the sidebar immediately.
 */
export interface RecentWorkspace {
  path: string;
  /** Epoch ms of the last time the workspace was opened. */
  openedAt: number;
  /** 目录不存在/不是目录（空工作区也据此显示徽标并禁用新建）。 */
  missing?: boolean;
}

/**
 * 工作区分组（如「A 系统」下聚合多个微服务工作区）：
 * - 单归属：每个工作区最多属于一个分组；
 * - 同组共享分组长期记忆、Skills/Commands/Subagents/Hooks/MCP 与工作区读写边界；
 * - 支持在分组级专用主目录 `homeWorkspace` 直接新建「分组级会话」。
 */
export interface WorkspaceGroup {
  id: string;
  name: string;
  /** 供个人总控模式匹配的口语简称/系统别名。 */
  aliases: string[];
  /** 系统架构说明、跨服务约定或派单注意事项。 */
  note?: string;
  /** 组内成员工作区绝对路径（保留排序、单归属去重）。 */
  workspaces: string[];
  /** 个人总控派发本组任务时的默认执行助手 id（单仓路由优先覆盖）。 */
  defaultAgentId?: string;
  /** 个人总控派发本组任务时的组级权限上限（单仓路由优先覆盖）。 */
  accessMode?: AccessMode;
  /** 个人总控派发本组任务时是否默认启用 Git Worktree 隔离。 */
  worktreeIsolation?: boolean;
  createdAt: number;
  updatedAt: number;
  /** 运行时派生字段（不落盘）：分组级会话专用目录 `<agentDir>/pidesktop-groups/<id>/workspace`。 */
  homeWorkspace?: string;
}

/** 新增或更新工作区分组时的表单载荷。 */
export interface WorkspaceGroupDraft {
  id?: string;
  name: string;
  aliases?: string[] | string;
  note?: string;
  workspaces: string[];
  defaultAgentId?: string;
  accessMode?: AccessMode;
  worktreeIsolation?: boolean;
}

export type ResourceScope = "global" | "group" | "project" | "package" | "bundled" | "temporary" | "unknown";

export interface SkillSummary {
  id: string;
  /** 目录名（slug，例如 chatanytime-skill-creator）；用于斜杠菜单检索与覆盖定位。 */
  slug?: string;
  name: string;
  description: string;
  source: string;
  scope: ResourceScope;
  /** 项目级 Skill 所属的工作区绝对路径（仅 scope === "project" 时填充，用于跨工作区展示与删除定位）。 */
  workspacePath?: string;
  /** 分组级 Skill 所属分组 id（仅 scope === "group" 时填充）。 */
  groupId?: string;
  /** 分组级 Skill 所属分组展示名（仅 scope === "group" 时填充）。 */
  groupName?: string;
  /** Absolute path to the SKILL.md file, so the agent can `read` it on invocation. */
  filePath?: string;
  defaultEnabled: boolean;
  enabled: boolean;
  toggleable: boolean;
  disableModelInvocation: boolean;
  /** 扫描期发现的轻量质量提示（缺 frontmatter / 缺描述 / 描述过长等；不阻断加载）。 */
  warnings?: string[];
  /** 同名 slug 覆盖了哪些更低优先级的来源（例如 ["随应用分发"]）。 */
  overrides?: string[];
}

/**
 * Skill 目录里的一个附件文件（SKILL.md 之外的可见文件）。
 * 路径统一用 `/` 分隔（相对 skill 目录），渲染端只展示、不据此读盘。
 */
export interface SkillFileEntry {
  path: string;
  size: number;
}

/**
 * Skill 附件按需预览结果（响应 `skill.inspect-file` → `skill-file-preview`）。
 * 同样只认已知 skill.id 与目录内安全相对路径；二进制文件明确标 binary=true，不乱码。
 */
export interface SkillFilePreview {
  id: string;
  path: string;
  content: string;
  truncated?: boolean;
  binary?: boolean;
  error?: string;
}

export type SkillUsageTrigger = "manual" | "auto" | "automation";

export interface SkillUsageEntry {
  /** 稳定聚合键：Skill 目录名（slug）。 */
  slug: string;
  /** 展示名（优先当前已发现目录，已移除时退回历史记录）。 */
  name: string;
  /** 当前已发现时对应的 SkillSummary.id，便于面板一键跳转/停用/删除。 */
  skillId?: string;
  scope?: ResourceScope;
  source?: string;
  /** 当前磁盘上是否仍存在该 Skill。 */
  installed: boolean;
  enabled: boolean;
  disableModelInvocation: boolean;
  /** 注入系统提示的估算字符数（停用或仅手动为 0）。 */
  prefixChars: number;
  /** 当前时间窗内总调用次数（manual + auto + automation）。 */
  total: number;
  manual: number;
  auto: number;
  automation: number;
  /** 历史累计总次数（不限时间窗）。 */
  allTimeTotal: number;
  /** 最近一次调用时间戳（毫秒）。 */
  lastAt?: number;
  /** 首次调用时间戳（毫秒）。 */
  firstAt?: number;
}

export interface SkillUsageDayEntry {
  date: string;
  total: number;
  manual: number;
  auto: number;
  automation: number;
}

export interface SkillUsageStats {
  /** 查询窗口天数（0 = 全部历史）。 */
  days: number;
  agentId?: string;
  totalCalls: number;
  manualCalls: number;
  autoCalls: number;
  automationCalls: number;
  enabledSkillCount: number;
  activeSkillCount: number;
  /** 当前已启用且常驻系统提示但在窗口内 0 次调用的沉睡 Skill 数量。 */
  dormantSkillCount: number;
  /** 沉睡常驻 Skill 合计占用的系统提示前缀估算字符数。 */
  dormantPrefixChars: number;
  /** 全部常驻 Skill 合计占用的系统提示前缀估算字符数。 */
  totalPrefixChars: number;
  items: SkillUsageEntry[];
  byDay: SkillUsageDayEntry[];
  eventCount: number;
  backfilled: boolean;
  backfillImported?: number;
  backfillScannedFiles?: number;
  generatedAt: number;
}

/**
 * Skill 详情：设置页选中某个 Skill 时按需读取（`skill.inspect` → `skill-detail`）。
 * 不进 ResourceCatalog——目录是高频推送，把 26 份 SKILL.md 每次都带上纯属浪费。
 */
export interface SkillDetail {
  /** 与请求同源的 SkillSummary.id（渲染端据此归位，连点不同条目不会串台）。 */
  id: string;
  /** SKILL.md 绝对路径（成功读取时给出）。 */
  filePath: string;
  /** SKILL.md 正文；读取失败为空串，超限时截断（contentTruncated=true）。 */
  content: string;
  contentTruncated?: boolean;
  /** SKILL.md 之外的附件（已过滤缓存目录与隐藏文件），按路径排序。 */
  files: SkillFileEntry[];
  /** 附件数量超上限时截断（只列前 SKILL_FILES_MAX 个）。 */
  filesTruncated?: boolean;
  /** 读取失败原因（文件已删除、无路径等）；成功时不带。 */
  error?: string;
}

/** 自定义斜杠命令摘要（命令目录下的 md 模板文件）。 */
export interface CommandSummary {
  /** 命令名 = md 文件名去扩展；斜杠菜单展示为 /<name>。 */
  name: string;
  description: string;
  scope: ResourceScope;
  /** 模板文件绝对路径。 */
  filePath?: string;
  /** 模板正文（剥掉 frontmatter），设置页编辑表单回填用。 */
  template?: string;
}

/** 设置页保存命令的载荷（写入哪个作用域目录）。 */
export interface CommandDraft {
  name: string;
  description?: string;
  template: string;
  scope: "project" | "group" | "global";
}

export type McpServerStatus = "connected" | "cached" | "failed" | "needs-auth" | "not-connected" | "disabled";

/**
 * OAuth 凭据生命周期状态（HTTP server）：idle = 无凭据/未开始，pending = 已打开
 * 授权页等回调，authorized = 已保存可用凭据，failed = 上一次授权失败。
 */
export type McpAuthState = "idle" | "pending" | "authorized" | "failed";

/**
 * MCP 服务器注册到会话里的一个工具（工具清单投影）。
 * Pi 的命名规则：`mcp__<server>__<tool>`，非法字符换成 `_`、超长时尾巴带哈希，
 * 所以 `fullName` 才是权威名称（短名只用于展示）。
 */
export interface McpToolSummary {
  /** 服务器内的工具短名（去掉 `mcp__<server>__` 前缀）。 */
  name: string;
  /** 注册全名（`mcp__…`）：排障/复制用，可能是带哈希后缀的截断名。 */
  fullName: string;
  /** 是否在活动集（direct 声明且未被角色级 overlay 关掉）。 */
  active: boolean;
  /** Pi 的暴露档位：codemode = 脚本模式（不声明给模型）、hidden = 角色级关闭。 */
  exposure?: "direct" | "codemode" | "deferred" | "hidden";
}

export interface McpServerSummary {
  name: string;
  /** 配置所在文件：项目 `.mcp.json` / 分组 `.mcp.json` / 用户全局 `mcp.json`（编辑表单回填与删除定位）。 */
  scope: "project" | "group" | "global";
  /** 连接方式：有 command 即 stdio，否则 HTTP。 */
  transport: "stdio" | "http";
  /** 以下为配置投影，供设置页编辑表单明文回填（与配置文件内容一致）。 */
  command?: string;
  args?: string[];
  url?: string;
  auth?: "none" | "oauth" | "bearer-env";
  bearerTokenEnv?: string;
  env?: Record<string, string>;
  /** HTTP 传输的额外请求头（标准 `.mcp.json` 的 headers 字段；明文=文件内容）。 */
  headers?: Record<string, string>;
  status: McpServerStatus;
  /** OAuth 凭据状态（仅 HTTP 且非 bearer-env 的 server 会出现）。 */
  authState?: McpAuthState;
  toolCount: number;
  /**
   * 已注册的工具清单（来自当前会话的工具注册表；没连接/没注册时不带）。
   * 只带名字不带描述：资源目录是高频推送，描述文本会让每帧膨胀好几倍。
   */
  tools?: McpToolSummary[];
  resourceCount?: number;
  failedAgoSeconds?: number;
  disabled: boolean;
  error?: string;
  /** OAuth 高级选项（编辑表单回填用，明文=配置文件内容）。 */
  oauth?: McpOAuthAdvanced;
  /** 每请求超时（秒）；未配置时为 undefined（运行时按 120 缺省值）。 */
  timeout?: number;
  /**
   * 工具暴露方式：`codemode` = 工具不进请求前缀，由模型在 codemode 脚本里检索调用；
   * 缺省（undefined）= `direct`，工具连同完整 schema 声明给模型。
   */
  exposure?: "direct" | "codemode";
}

/**
 * OAuth 高级选项（预注册客户端等）。字段与 Pi 的 `McpOAuthConfig` 对齐，
 * 适配层原样透传：不支持动态客户端注册（DCR）的服务器靠 clientId 才能完成授权；
 * callbackUrl/callbackPort 用于已在授权服务器登记固定回调地址的客户端。
 * 所有字段可选，留空即不写进配置文件。
 */
export interface McpOAuthAdvanced {
  /** 预注册的客户端 ID；不填则由 pi 动态注册。 */
  clientId?: string;
  /** 客户端密钥；支持 `${ENV}` / `!cmd` 引用（同请求头规则，由 Pi 展开）。 */
  clientSecret?: string;
  /** 已登记的固定回调地址（http，且必须是 localhost / 127.0.0.1 / [::1]）。 */
  callbackUrl?: string;
  /** 回调端口；不写 callbackUrl 时用它，否则随机端口。 */
  callbackPort?: number;
  /** 申请的授权范围（空格分隔）；缺省用服务端声明的范围。 */
  scope?: string;
  /** 动态注册时的 client_name；缺省 pi。 */
  clientName?: string;
  /** 不填 clientId 时的自我标识方式：dcr（默认，动态注册）/ cimd（pi 的 Client ID 文档）。 */
  clientRegistration?: "dcr" | "cimd";
  /** 授权服务器元数据地址（RFC 8414 / OIDC discovery）；服务端指向错误时用它。 */
  authServerMetadataUrl?: string;
}

export interface McpServerConfigDraft {
  name: string;
  scope: "project" | "group" | "global";
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  auth?: "none" | "oauth" | "bearer-env";
  bearerTokenEnv?: string;
  env?: Record<string, string>;
  /** HTTP 传输的额外请求头（每行 名称=值 的表单输入解析结果）。 */
  headers?: Record<string, string>;
  /** OAuth 高级选项（仅 HTTP 且非 bearer-env 时有意义）。 */
  oauth?: McpOAuthAdvanced;
  /** 每请求超时（秒）；缺省 120（迁移前 MCP_CALL_TIMEOUT_MS 的口径）。 */
  timeout?: number;
  /**
   * 工具暴露方式：缺省 `direct`（工具声明给模型）；`codemode` 则只在脚本内可达，
   * 不占请求前缀（见 McpServerConfigEntry.exposure）。
   */
  exposure?: "direct" | "codemode";
}

/**
 * 钩子监听的会话生命周期事件（Pi 扩展事件名的稳定子集 + 一个 app 自造事件）。
 * 注意粒度：agent_end 是一次完整回复（含全部工具调用小轮）**彻底结束**，只触发一次；
 * 它的底层触发点是 Pi 的 `agent_settled`（不是 `agent_end`——后者只是一个底层 run
 * 边界，自动重试/压缩恢复/排队消息之后还会继续，2026-10-20 用户报「整个会话没完全
 * 结束就弹通知」）。
 * turn_end 是每个模型调用小轮结束，一次回复会触发多次。
 * session_end 不是 Pi 事件：Pi 的 session_shutdown 只在 AgentSessionRuntime 拆除时
 * 触发，PiDesktop 走的是 session.dispose()，因此该事件由 app 在销毁会话记录前自造
 * （park 切会话不触发；退出应用与进程被杀不保证送达）。
 */
export type HookEventName =
  | "session_start"
  | "tool_call"
  | "tool_execution_end"
  | "agent_end"
  | "turn_end"
  | "user_input"
  | "tool_result"
  | "session_before_compact"
  | "session_end";

/**
 * 钩子动作。notify/http/block 是 app 内置动作（零脚本），command 是用户 shell
 * 逃生舱。阻断语义只在列出的可阻断事件上有（见 hooks-config 的三份白名单）：
 * block 仅 tool_call / user_input；command.blocking 仅 tool_call / user_input /
 * session_before_compact；command.wait 仅观察型事件（tool_execution_end /
 * turn_end / agent_end / session_end）。tool_call 上的非阻断动作按观察语义执行。
 */
export type HookAction =
  | { kind: "notify"; title?: string; body?: string }
  | { kind: "http"; url: string }
  | { kind: "block"; deny: string[] }
  | { kind: "command"; command: string; blocking?: boolean; /** 观察事件默认异步；打开后等待命令结束。 */ wait?: boolean };

/** pidesktop-hooks.json 中的一条钩子规则；name 在单个配置文件内唯一。 */
export interface HookRule {
  name: string;
  event: HookEventName;
  /** 工具名匹配（仅工具事件有意义：tool_call / tool_execution_end / tool_result）；缺省匹配全部工具。只含字母/数字/下划线/竖线时按精确工具名集合，否则按正则。 */
  matcher?: string;
  /** App-owned 停用标记，语义与 MCP 的 disabled 一致。 */
  disabled?: boolean;
  /** command 动作超时毫秒；缺省 10s，允许 1s–120s。 */
  timeoutMs?: number;
  action: HookAction;
}

/** 面板保存钩子时的载荷（规则 + 写入哪个作用域文件）。 */
export interface HookRuleDraft {
  name: string;
  scope: "project" | "group" | "global";
  event: HookEventName;
  matcher?: string;
  timeoutMs?: number;
  action: HookAction;
}

/** 资源目录中的钩子投影（面板列表项）。 */
export interface HookSummary {
  name: string;
  event: HookEventName;
  matcher?: string;
  actionKind: HookAction["kind"];
  /** 完整动作定义（面板“编辑”回填表单用）。 */
  action: HookAction;
  /** 动作的一行摘要（命令 / URL / 正则条数 / 通知文案）。 */
  actionPreview: string;
  /** tool_call 事件上的拦截型钩子（block 或 blocking command）。 */
  blocking: boolean;
  scope: "project" | "group" | "global";
  /** 项目钩子当前规则指纹的审批状态；全局/分组规则不需要审批。 */
  trust?: "trusted" | "pending";
  enabled: boolean;
}

/**
 * 自动化工作台全局运行策略（持久化于 `<agentDir>/pidesktop-automation/config.json`，不占 settings.json）。
 */
export interface AutomationConfig {
  /** 全局最大并发后台运行数（1–5，默认 2）；同工作区与同任务仍自动互斥串行。 */
  maxConcurrent: number;
  /** 单次后台运行的默认超时分钟数（0 = 不限时；默认 30 分钟）。 */
  defaultTimeoutMinutes: number;
}

/** 当前正在执行的后台自动化/派发任务快照（实时推送给工作台与侧栏）。 */
export interface AutomationActiveRun {
  taskId: string;
  taskName: string;
  agentId: string;
  agentName: string;
  sessionId?: string;
  workspace?: string;
  trigger: "cron" | "manual" | "dispatch";
  startedAt: number;
  attempt: number;
  maxAttempts: number;
  /** 打回续跑的轮次（>=2 时展示返工轮次徽标）。 */
  round?: number;
  /** 打回续跑时的修改意见摘要。 */
  feedback?: string;
  teamMode?: boolean;
  skillName?: string;
  /** 后台助手中途通过 worker_report 抛出的待拍板问题（存在即置顶进「需我处理」）。 */
  humanQuestion?: string;
  /** 待拍板问题的快捷选项（可选）。 */
  questionOptions?: string[];
  /** 若启用 Git Worktree 隔离，记录所在临时分支名。 */
  worktreeBranch?: string;
  /** 是否为只读共享锁任务（同工作区可并行）。 */
  readOnly?: boolean;
  /** 当前后台任务 Todo 进度摘要（来自会话 todoStore）。 */
  todoProgress?: { done: number; total: number; current?: string };
  /** 当前正在执行的工具名与摘要（来自会话 live executions）。 */
  activeTool?: { name: string; label?: string; startedAt: number };
}

/** 当前在队列中等待执行的任务快照。 */
export interface AutomationQueuedRun {
  taskId: string;
  taskName: string;
  agentId: string;
  agentName: string;
  /** 若为打回续跑或会话绑定任务，排队期即可定位原会话 id。 */
  sessionId?: string;
  workspace?: string;
  trigger: "cron" | "manual" | "dispatch";
  enqueuedAt: number;
  waitingFor: string;
  round?: number;
  feedback?: string;
  /** 排队优先级（用户追问/重试为 high，可插队并使用 +1 交互槽位）。 */
  priority?: "high" | "normal";
}

/** 调度器实时队列状态（活跃 + 排队）。 */
export interface AutomationQueueState {
  active: AutomationActiveRun[];
  queued: AutomationQueuedRun[];
  /** 调度器是否处于全局暂停态。 */
  paused?: boolean;
}

/** 后台派发任务完成/需要审批时的回传目标（Personal Agent 闭环）。 */
export interface AutomationReplyTarget {
  /** 发起派发的会话 id（Personal 主线会话 id）。 */
  sessionId: string;
  /** 发起派发的会话文件路径（冷恢复回流用）。 */
  sessionPath?: string;
  /** 发起派发会话归属角色 id（冷恢复用）。 */
  agentId?: string;
  /** 关联的外部 IM 会话键（如 `feishu:feishu-main:p2p:ou_xxx`），用于主动推送或审批路由。 */
  imSessionKey?: string;
  /** 派发来源标记：personal 表示由个人总控派发，启用回执回流与权限转发。 */
  source?: "personal";
  /** 宿主自动分配的同轮派发批次 id（总控单回合连发多个任务时用于聚合汇总）。 */
  batchId?: string;
  /** Personal 主线 `@助手` 确定性直呼的专职助手署名（回报直接以该专职助手气泡呈现）。 */
  directAgent?: { id: string; name: string };
}

/**
 * 后台派发任务的远端 Git 目标快照配置（主要由代码仓库 Webhook 触发的 Review 任务使用）：
 * 系统在启动后台助手前，先于源仓库静默执行 `git fetch` 并创建分离头 Worktree 指向 `targetSha`，
 * 即使任务运行在 `read-only` 权限下也能读取最新提交 diff，且零副作用、绝不碰用户当前主工作区。
 */
export interface AutomationGitTarget {
  /** Git remote 名称（缺省 `"origin"`）。 */
  remote?: string;
  /** 需要拉取的远端 ref（如 `"refs/heads/main"` 或分支名）。 */
  ref?: string;
  /** 目标 commit SHA（检出到分离头 Worktree）。 */
  targetSha: string;
  /** 可选基线 commit SHA（用于 diff 提示）。 */
  baseSha?: string;
  /** 任务结算后是否自动清理该临时只读 Worktree（缺省 true）。 */
  cleanupOnFinish?: boolean;
}

/** 立即或延时派发一条一次性后台任务的载荷（工作台快速派发栏 / AI 派发工具共用）。 */
export interface AutomationDispatchInput {
  name: string;
  prompt: string;
  /** 执行角色；缺省取当前助手。 */
  agentId?: string;
  /** 执行工作区（完整绝对路径）。 */
  workspace: string;
  model?: { provider: string; id: string };
  accessMode?: AccessMode;
  skillName?: string;
  subagentName?: string;
  teamMode?: boolean;
  timeoutMinutes?: number;
  maxRetries?: number;
  /** 延时派发秒数；缺省或 <=0 表示立刻入队执行。 */
  delaySeconds?: number;
  /** 极简路由备注（仅背景/约束，不含实现方案；可选）。 */
  routingNote?: string;
  /** 是否为主动建议型派单（proactiveMode=observe 时转建议卡待人工批准）。 */
  proactive?: boolean;
  /** 是否在独立 Git Worktree 中执行（由路由表决定，避免同仓库写锁串行）。 */
  worktreeIsolation?: boolean;
  /** 可选远端 Git 快照目标（拉取远端最新提交到独立分离头 Worktree 后再执行）。 */
  gitTarget?: AutomationGitTarget;
  /** 完成后回传与审批转发目标（Personal Agent 总控派发时自动绑定）。 */
  replyTo?: AutomationReplyTarget;
  /** 发起派单的源工作区（跨工作区派单时用于安全镜像 `.pidesktop/attachments/` 附件）。 */
  sourceWorkspace?: string;
  /** 显式附带的源工作区附件路径列表（可选）。 */
  attachments?: string[];
}

/**
 * 自动化任务调度规则：cron 周期 / after 相对延时一次性 / at 绝对时间一次性。
 * 一次性规则保存规范化后的 `scheduledAt`（epoch ms），到期投递后任务转为已完成。
 */
export type AutomationSchedule =
  | { kind: "cron"; cron: string; /** IANA 时区名；缺省跟随系统。 */ timezone?: string }
  | { kind: "after"; afterSeconds: number; scheduledAt: number }
  | { kind: "at"; scheduledAt: number };

/** 近一次运行摘要（列表/详情展示）。 */
export interface AutomationRunInfo {
  /** 运行所用会话 id（回看入口）。 */
  sessionId: string;
  startedAt: number;
  /**
   * ok=正常完成；error=真实失败；aborted=运行被中止（用户停止或连接中断）；
   * delivered=会话绑定任务已把提醒投递进原会话（只代表消息入队/送达，
   * 不代表模型执行完成——与参考项目 lastDelivery 同口径）。
   * aborted 与 error 分开：中止不是失败，运行记录页不该给它红色失败态
   * （2026-09-10 会话复盘：ok/err 二态把一次「流被截断」的日报记成了成功）。
   */
  status: "ok" | "error" | "aborted" | "delivered";
  /** 结果摘要（最后一段助手文本，已剥离 HTML 标签）。 */
  preview?: string;
  error?: string;
}

/** 工作区交付物文件变更摘要（任务结束时对比运行前后 git 状态 + 工具产物双源自动采集）。 */
export interface AutomationDeliverableFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  added?: number;
  removed?: number;
  /** 是否由后台助手在 worker_report 中显式声明为核心交付物（UI 置顶高亮）。 */
  featured?: boolean;
}

/** 任务单验收状态：pending=待处理/待验收/未读；approved=已归档/已读；reworked=已打回续跑（由新一轮替代）。 */
export type AutomationReviewState = "pending" | "approved" | "reworked";

/**
 * 任务完成后的收件箱结算策略：
 * - review：进入「待验收改动」（适合代码修改、显式派发单）
 * - briefing：进入「最新简报」（同规则仅最新一期未读，适合日报/巡检）
 * - silent：静默自维护（成功直接自动归档，仅失败/超时冒泡到「需处理」）
 */
export type AutomationCompletionPolicy = "review" | "briefing" | "silent";

/**
 * 一条持久化的运行历史记录（`pidesktop-automation/runs.jsonl` 事件流，全角色共用）。
 * taskName/agentName 是快照：任务/角色被删后记录仍可读。preview/error 二选一（成功/失败）。
 * 不快照 prompt——详情展开时按 taskId 从 store.automation 现查，任务已删则不显示该行。
 */
export interface AutomationRunRecord {
  /** 运行记录 id（randomUUID，与 automation.run.open 的寻址键）。 */
  id: string;
  taskId: string;
  /** 快照：任务被删后记录仍可读。 */
  taskName: string;
  agentId: string;
  /** 快照。 */
  agentName: string;
  /**
   * 回看入口（AutomationRunInfo.sessionId 同源）。**skipped 记录没有会话，故可选**：
   * 跳过不是一次运行，不该出现在会话列表里，也没有可打开的会话。
   */
  sessionId?: string;
  startedAt: number;
  durationMs: number;
  /**
   * 同 {@link AutomationRunInfo.status}：ok / error / aborted / delivered；
   * 外加 **skipped** = 本轮本该运行但被跳过（应用未运行 / 任务被暂停 / 上一轮未结束）。
   * skipped 是中性态，不是失败：它只进运行记录，**绝不写 task.lastRun**
   * （lastRun 语义是「上一次实际运行」，被跳过覆盖会让「上次成功时间」丢失）。
   * delivered 同样是中性态：它只表示提醒已进入会话，不代表模型执行完成。
   */
  status: "ok" | "error" | "aborted" | "skipped" | "delivered";
  /** 跳过原因（仅 skipped）；同时作为界面上的说明文案。 */
  skipReason?: string;
  /** 运行方式：后台新会话执行 / 投递进原会话。缺省视为 background（旧记录）。 */
  deliveryMode?: "background" | "session";
  /** 触发来源：cron 定时 / manual 手动重跑 / dispatch 快速派发或 AI 派单。 */
  trigger: "cron" | "manual" | "dispatch";
  /** 实际执行工作区路径快照（便于在工作台识别运行来源）。 */
  workspace?: string;
  /** 本次运行使用的模型 id（回退链解析后的结果）。 */
  modelId?: string;
  /** 本次运行绑定的技能名快照。 */
  skillName?: string;
  /** 本次运行是否启用了团队模式。 */
  teamMode?: boolean;
  /** 重试时的实际尝试次数（>=2 才携带）。 */
  attempt?: number;
  /** 是否因达到超时上限而被中止。 */
  timedOut?: boolean;
  /** 值守任务命中「无变更静默归档」时置为 true。 */
  silentNoChange?: boolean;
  /** 看板验收状态：缺省由前端按 status 与 completionPolicy 推导。 */
  reviewState?: AutomationReviewState;
  /** 本次运行结算策略快照（任务被删后仍按原策略归类）。 */
  completionPolicy?: AutomationCompletionPolicy;
  /** 是否已向 Personal 总控主线/单一 IM 通道汇报过结果。 */
  reportedToPersonal?: boolean;
  /** 最近一次验收或打回的时间戳。 */
  reviewedAt?: number;
  /** 返工轮次（打回续跑时递增，>=2 才携带）。 */
  round?: number;
  /** 打回续跑时附带的修改意见摘要。 */
  feedback?: string;
  /** 本次运行改动的文件摘要（最多 20 条，含 Git 变更与工具落盘产物双源合并）。 */
  changedFiles?: AutomationDeliverableFile[];
  /** 后台助手通过 worker_report 显式声明的非文件类核心交付物（如预览 URL / 在线链接，最多 8 条）。 */
  deliverables?: string[];
  /** 后台助手通过 worker_report 声明的结构化结局（ready/partial/blocked/dropped/handback）。 */
  workerOutcome?: PersonalWorkerOutcome;
  /** 后台助手提出的具体待拍板问题（存在即进「需我处理」）。 */
  humanQuestion?: string;
  /** 待拍板问题的快捷选项。 */
  questionOptions?: string[];
  /** 后台助手退单原因（workerOutcome === "handback"）。 */
  handbackReason?: string;
  /** 是否因应用重启/进程异常而中断（抽屉显示「中断待恢复」并支持一键重试）。 */
  interrupted?: boolean;
  /** 若使用 Git Worktree 并行隔离，记录实际 worktree 绝对路径与分支名。 */
  worktreePath?: string;
  worktreeBranch?: string;
  /** 最后一段助手文本截断 240 字（已清洗 HTML 标签）。 */
  preview?: string;
  error?: string;
}

/** 自动化任务（定时规则或一次性派发任务）。 */
export interface AutomationTask {
  id: string;
  name: string;
  /** 任务类型：schedule=定时/提醒规则；dispatch=工作台快速派发或 AI 派单任务。缺省按 schedule 推断。 */
  kind?: "schedule" | "dispatch";
  schedule: AutomationSchedule;
  /** 触发后让 Agent 做什么。 */
  prompt: string;
  /** 归属 Agent（创建时取当前或显式指定）。 */
  agentId: string;
  /**
   * 绑定的目标会话：到点把提示词作为普通用户消息投递进该会话（沿用上下文）。
   * 缺省 = 后台会话执行。
   */
  sessionId?: string;
  /** 创建时快照的会话文件路径；冷启动投递定位用，可能因会话删除/未落盘而失效。 */
  sessionPath?: string;
  /** 创建时快照的会话标题（列表展示；不随会话改名自动更新）。 */
  sessionTitle?: string;
  /** 一次性任务完成的时间；存在即表示已完成（同时 enabled=false）。 */
  completedAt?: number;
  /** 任务执行使用的工作区（完整绝对路径；缺省/失效时见 workspaceIssue）。 */
  workspace?: string;
  /** 任务工作区无法解析时的阻塞原因；存在即显示「需重新选择工作区」，执行侧拒绝回落当前工作区。 */
  workspaceIssue?: string;
  /** 执行时所用模型；缺省 = 该 Agent 默认模型或全局默认。 */
  model?: { provider: string; id: string };
  /** 权限；无人值守下受限模式会触发权限确认而挂起。 */
  accessMode: AccessMode;
  /** 可选绑定技能（触发时自动按 /skill 规范展开）。 */
  skillName?: string;
  /** 可选绑定子智能体（触发时沿用其角色指令与默认模型）。 */
  subagentName?: string;
  /** 后台执行时是否开启团队模式（激活 team_* 工具，让后台 Lead 可拉起成员协作）。 */
  teamMode?: boolean;
  /** 单次运行超时分钟数覆盖；缺省继承全局默认超时，0 表示不限时。 */
  timeoutMinutes?: number;
  /** 失败自动重试次数（0–3，默认 0）。 */
  maxRetries?: number;
  /** 后台会话策略：new=每次新建会话（默认）；daily=同任务当日复用同一条专属会话。 */
  sessionPolicy?: "new" | "daily";
  /** cron 错过触发点策略：skip=记录跳过（默认）；catchup=4 小时内开机自动补跑一次。 */
  misfirePolicy?: "skip" | "catchup";
  /** 完成后工作台收件箱结算策略（缺省按触发类型与改动文件智能推导）。 */
  completionPolicy?: AutomationCompletionPolicy;
  /** 值守/巡检类任务无增量变更时自动静默归档（不标未读、不唤醒总控）。 */
  silentWhenNoChange?: boolean;
  /** 开启 Personal 模式时，定时任务跑完是否自动向个人总控主线/单一 IM Bot 汇报结论。 */
  reportToPersonal?: boolean;
  /** Personal Agent 派发时的回传目标：结算自动汇报主线/IM、权限审批透传单入口 Bot。 */
  replyTo?: AutomationReplyTarget;
  /** 是否启用 Git Worktree 并行隔离执行（继承命中项目路由配置）。 */
  worktreeIsolation?: boolean;
  /** 可选远端 Git 快照目标（启动前自动 fetch + 分离头 Worktree，适用于 Webhook Code Review）。 */
  gitTarget?: AutomationGitTarget;
  enabled: boolean;
  createdAt: number;
  lastRun?: AutomationRunInfo;
}

// —— 入站 Webhook 网关（主进程独立 HTTP 接入 → 总控分诊 / 直连派单）——

export type WebhookProvider = "gitee" | "github" | "gitlab" | "generic";
export type WebhookHost = "127.0.0.1" | "0.0.0.0";
export type WebhookAuthMode = "gitee-sign" | "token" | "hmac-sha256" | "none";
export type WebhookDeliveryMode = "personal-main" | "personal-silent" | "direct";
export type WebhookEventType = "push" | "merge_request" | "tag" | "note" | "ping" | "generic";
export type WebhookSeverity = "p0" | "p1" | "info";

/** 通用 JSON Webhook 字段提取点路径（例如 `alerts.0.labels.alertname`）。 */
export interface WebhookGenericFieldMap {
  titlePath?: string;
  bodyPath?: string;
  severityPath?: string;
  fingerprintPath?: string;
  sourcePath?: string;
  urlPath?: string;
}

export interface WebhookRule {
  /** 规则 ID（组成接入路径 `/webhooks/<id>`；仅限字母/数字/下划线/短横线）。 */
  id: string;
  /** 可读名称（如「订单服务 Gitee 审查」）。 */
  name: string;
  enabled: boolean;
  provider: WebhookProvider;
  authMode: WebhookAuthMode;
  /** 仅标记密钥是否已写入 credentials.json（safeStorage）；明文永不落盘规则文件。 */
  secretConfigured?: boolean;
  /** 允许的标准化事件类型（空/缺省 = 全部非 ping 事件）。 */
  events?: string[];
  /** 分支过滤规则（支持 `*` 通配，如 `main`、`release/*`；空 = 全部分支）。 */
  branches?: string[];
  /** 忽略关键词（命中提交说明/PR 标题/评论时跳过；缺省内置 `[skip ai]` / `[skip review]`）。 */
  ignorePatterns?: string[];
  /** 可选仓库名/路径过滤（子串或通配符）。 */
  repoFilter?: string;
  /** 投递执行策略：personal-main=进总控主线；personal-silent=静默分诊后汇报；direct=直连后台助手。 */
  deliveryMode: WebhookDeliveryMode;
  /** 可选显式绑定的个人总控项目路由 id（PersonalDispatchRoute.id）。 */
  routeId?: string;
  /** 可选显式目标工作区绝对路径（缺省按路由反查）。 */
  workspace?: string;
  /** 可选默认推荐执行助手 id。 */
  agentId?: string;
  /** 规则级权限上限（缺省 `"read-only"`，面向安全 Code Review）。 */
  accessMode: AccessMode;
  /** 是否在后台执行前自动 git fetch 并创建独立只读 Worktree 快照（缺省 true）。 */
  autoFetchWorktree: boolean;
  /** 同仓库同分支连续推送防抖合并秒数（0–120，缺省 10）。 */
  debounceSeconds: number;
  /** 同指纹告警/事件冷却抑制秒数（0–86400，缺省 0 = 关闭防骚扰冷却）。 */
  cooldownSeconds?: number;
  /** 是否遵循个人总控免打扰时段（Quiet Hours，缺省 false；开启后非 P0 事件在免打扰时段降噪静默，P0 紧急告警仍直通）。 */
  respectQuietHours?: boolean;
  /** 通用 JSON Webhook 可选字段映射（监控告警 / 工单 / CI / 邮件网关）。 */
  fieldMap?: WebhookGenericFieldMap;
  /** 可选分诊/审查补充指令。 */
  instruction?: string;
}

export interface WebhookGatewayConfig {
  enabled: boolean;
  host: WebhookHost;
  port: number;
  rules: WebhookRule[];
}

export interface WebhookCommitSummary {
  sha: string;
  message: string;
  author?: string;
  url?: string;
  added?: string[];
  modified?: string[];
  removed?: string[];
}

export interface WebhookNormalizedEvent {
  deliveryId: string;
  ruleId: string;
  ruleName: string;
  provider: WebhookProvider;
  eventType: WebhookEventType;
  rawEvent: string;
  action?: string;
  repoName?: string;
  repoFullName?: string;
  repoUrl?: string;
  ref?: string;
  branch?: string;
  targetBranch?: string;
  beforeSha?: string;
  afterSha?: string;
  prNumber?: number;
  prTitle?: string;
  prBody?: string;
  prUrl?: string;
  commentBody?: string;
  compareUrl?: string;
  sender?: string;
  commits?: WebhookCommitSummary[];
  changedFiles?: string[];
  /** 通用事件严重等级（p0=紧急直通 / p1=重要 / info=常规）。 */
  severity?: WebhookSeverity;
  /** 通用事件防骚扰指纹（用于跨请求冷却去重）。 */
  fingerprint?: string;
  /** 通用事件来源系统/服务名（如 Prometheus / Sentry / 工单系统）。 */
  sourceLabel?: string;
  receivedAt: number;
  /** 原始 JSON 载荷落盘路径（避免大 JSON 塞进模型上下文）。 */
  payloadPath?: string;
  /** 防抖合并后的所有关联投递记录 id（用于运行时结果回写全部对应投递）。 */
  deliveryIds?: string[];
  /** 防抖合并的原始事件条数（>1 时展示）。 */
  coalescedCount?: number;
}

export type WebhookDeliveryStatus = "accepted" | "filtered" | "duplicate" | "rejected" | "ping" | "error";

export interface WebhookDeliveryRecord {
  id: string;
  ruleId: string;
  ruleName: string;
  provider: WebhookProvider;
  eventType: WebhookEventType;
  rawEvent: string;
  repoFullName?: string;
  branch?: string;
  sender?: string;
  status: WebhookDeliveryStatus;
  reason?: string;
  httpStatus: number;
  receivedAt: number;
  payloadPath?: string;
  summary?: string;
  coalescedCount?: number;
}

export interface WebhookGatewayStatus {
  enabled: boolean;
  listening: boolean;
  host: WebhookHost;
  port: number;
  endpoint?: string;
  /** 本机非回环局域网地址列表（用于内网 Git 仓库填写 Webhook URL）。 */
  lanEndpoints: string[];
  error?: string;
  updatedAt: number;
  ruleCount: number;
  activeRuleCount: number;
  recentDeliveryCount: number;
}

export interface ResourceCatalog {
  skills: SkillSummary[];
  /**
   * 全工作区可见 Skill 汇总（设置页「Skill」「Agent 角色」与自动化表单视图用）：
   * 包含当前工作区全部技能 + 其它已知工作区（助手绑定目录、最近工作区、总控路由、自动化任务）
   * 中的项目级 Skill（每条带 `workspacePath` 标记来源项目）。
   * 对话 `/` 菜单与上下文中心仍只消费 `skills`（严格限定当前工作区）。
   */
  allSkills?: SkillSummary[];
  commands: CommandSummary[];
  mcpServers: McpServerSummary[];
  todos: Todo[];
  /** 全局跨会话的日历与个人待办（bootstrap 初始注入；后续通过 calendar-todos 全量替换）。 */
  calendarTodos?: CalendarTodo[];
  /** 激活助手的记忆主题摘要（面板治理视图，不经工作区过滤；正文按需读）。 */
  memory: MemoryEntry[];
  /** 三档合并后的子智能体定义（项目 > 用户全局 > 内置；同 id 或同名后者覆盖前者）。 */
  subagents: SubagentDefinition[];
  /** 双作用域合并后的钩子规则（项目覆盖全局）。 */
  hooks: HookSummary[];
  /** 钩子总开关（settings.hooks 的实时投影），面板头部的治理开关。 */
  hooksEnabled: boolean;
  /** 全部角色的自动化定时任务与派发任务（工作台按状态/类型分组展示）。 */
  automation: AutomationTask[];
  /** 全角色自动化运行历史（新增/裁剪后全量推送；bootstrap 初始注入）。 */
  automationRuns: AutomationRunRecord[];
  /** 自动化工作台全局策略（并发数/默认超时；bootstrap 初始注入）。 */
  automationConfig?: AutomationConfig;
  /** 自动化调度器实时队列状态（活跃运行 + 排队；bootstrap 初始注入）。 */
  automationQueue?: AutomationQueueState;
  /** 个人总控运行态快照（暂停态 / 未送达回报数 / 观察模式待确认建议；bootstrap 初始注入）。 */
  personalStatus?: PersonalRuntimeStatus;
  /**
   * 作品清单（全局跨工作区）。**必须在 bootstrap 快照里带一份**：utility 的
   * 启动推送（`gallery.apps`）发得比渲染端订阅早（main 先 fork runtime 再建窗口），
   * 只靠推送会让冷启动后作品墙一直空到下一次变更（实测：重启后作品「没了」，
   * 而磁盘上清单完好）。与 todos / automation / automationRuns 同口径。
   */
  gallery: GalleryAppModel[];
  diagnostics: string[];
}

/**
 * Native (non-Pi-extension) capability types below. These back the self-built
 * MCP / Skill / Subagent / Todo features and are layered in over the refactor
 * phases. They intentionally avoid any Pi-extension trust/approval model.
 */

export type TodoStatus = "pending" | "in_progress" | "completed";

export type CalendarTodoPriority = "low" | "medium" | "high";
export type CalendarTodoStatus = "todo" | "done";
export type CalendarTodoSource = "manual" | "ai";

/** 全局跨会话的日历与个人待办（与会话级 ai todo_write 清单完全分离）。 */
export interface CalendarTodo {
  id: string;
  title: string;
  /** 可选本地日期 YYYY-MM-DD；缺省表示「随时待办（未排期）」。 */
  dueDate?: string;
  /** 可选时间 HH:mm。 */
  dueTime?: string;
  priority: CalendarTodoPriority;
  status: CalendarTodoStatus;
  /** 可选关联工作区绝对路径。 */
  workspace?: string;
  /** 可选关联助手 id（缺省表示自动/当前助手）。 */
  agentId?: string;
  note?: string;
  source: CalendarTodoSource;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

export interface CalendarTodoCreateInput {
  title: string;
  dueDate?: string;
  dueTime?: string;
  priority?: CalendarTodoPriority;
  workspace?: string;
  agentId?: string;
  note?: string;
  source?: CalendarTodoSource;
}

export interface CalendarTodoPatch {
  title?: string;
  /** 传 "" 清空日期（回到随时待办）。 */
  dueDate?: string;
  /** 传 "" 清空时间。 */
  dueTime?: string;
  priority?: CalendarTodoPriority;
  status?: CalendarTodoStatus;
  /** 传 "" 清空关联工作区。 */
  workspace?: string;
  /** 传 "" 清空关联助手。 */
  agentId?: string;
  note?: string;
}

/** dsh 式最小条目形状：整表替换语义下不需要稳定 id / 备注 / 时间戳。 */
export interface Todo {
  content: string;
  status: TodoStatus;
  /**
   * 验收命令（可选）：条目从非 completed 转为 completed 时由 todo_write 自动执行，
   * 退出码非 0 / 超时 / 未获授权即退回 in_progress。只由模型在清单里声明，
   * 用户不直接编辑（单一所有者语义不变）。
   */
  verify?: string;
  /** 最近一次验收完成时间（ms）。仅在 content + verify 未变时保留。 */
  verifiedAt?: number;
  /** 最近一次验收是否通过（未执行/被拒绝时不写，保持「待验收」）。 */
  verifyOk?: boolean;
}

/**
 * 记忆总览里的单个逻辑库（某个助手的助手库，或某个工作区的项目库）。
 * 每个库携带完整原子条目（单条 ≤800 字）、同源冻结索引快照与健康检查结果。
 */
export interface MemoryOverviewLibrary {
  /** 唯一标识：助手库为 `agentId`，分组库为 `group:<groupId>`，项目库为 `project:<工作区绝对路径>`。 */
  id: string;
  name: string;
  library: MemoryLibrary;
  /** 助手库时为助手 id；其余库省略。 */
  agentId?: string;
  /** 项目库时为工作区路径；其余库省略。 */
  workspace?: string;
  /** 分组库时为分组 id；其余库省略。 */
  groupId?: string;
  /** 分组库时为分组名称；其余库省略。 */
  groupName?: string;
  entries: MemoryEntry[];
  /** 与会话注入同一函数的冻结索引快照。 */
  index: MemorySnapshot;
  /** 记忆库健康检查（含缺失代码锚点、零命中陈旧、重复候选与预算压力）。 */
  health: MemoryHealth;
}

export interface MemoryOverview {
  libraries: MemoryOverviewLibrary[];
  /** 构建时刻（epoch ms）。 */
  at: number;
}

export type MemoryOrganizeActionKind = "archive" | "supersede" | "update" | "unpin";

export interface MemoryOrganizeActionSummary {
  action: MemoryOrganizeActionKind;
  entryId: string;
  title: string;
  reason: string;
  replacementId?: string;
  replacementTitle?: string;
}

export interface MemoryOrganizeBatchSummary {
  id: string;
  at: number;
  source: "idle" | "manual";
  tier: "l1" | "l2" | "l1+l2";
  libraryId: string;
  libraryName: string;
  library: MemoryLibrary;
  agentId?: string;
  workspace?: string;
  groupId?: string;
  scanned: number;
  archivedCount: number;
  supersededCount: number;
  updatedCount: number;
  unpinnedCount: number;
  model?: string;
  backupPath?: string;
  undoneAt?: number;
  actions: MemoryOrganizeActionSummary[];
}

export interface MemoryOrganizeStatus {
  running: boolean;
  runningLibraryName?: string;
  lastRunAt?: number;
  lastNotice?: { at: number; ok: boolean; text: string };
  recentBatches: MemoryOrganizeBatchSummary[];
}

/**
 * A background process left running by a bash tool execution (e.g. a dev
 * server started with `nohup ... &` / `( ... & )`). Tracked by the utility
 * process so the task panel can show and kill it.
 */
export interface BackgroundProcess {
  id: string;
  /** The bash command that launched it (as invoked by the agent). */
  command: string;
  pid: number;
  startedAt: number;
}

export type DelegationRole = "explore" | "research" | "implement" | "review" | "custom";
export type DelegationStatus = "running" | "completed" | "failed" | "cancelled";

export interface DelegationSummary {
  id: string;
  parentSessionId: string;
  childSessionId: string;
  role: DelegationRole;
  status: DelegationStatus;
  goal: string;
  modelId?: string;
  startedAt: number;
  completedAt?: number;
  /** Last assistant text emitted by the child session, if any. */
  preview?: string;
  error?: string;
}

/**
 * AI 回复期间排队的待发送消息（Pi 会话 steering/followUp 队列的快照投影，
 * 只含当前激活会话）。followUp 是默认形态：本轮回复结束后作为下一轮 user
 * 消息注入；steering 由“立即发送”升级而来：当前回合下一次模型调用前插入。
 * 消息带图片时主进程在队列镜像里保存完整图片数据，快照只投影数量——
 * 高频快照不携带大 base64，编辑/删除/立即发送仍按既有 kind+index+text 寻址。
 */
/** 一次斜杠调用：Skill（读 SKILL.md 后执行）或自定义命令（展开 md 模板）。 */
export interface SlashInvocation {
  kind: "skill" | "command";
  name: string;
}

export interface QueuedMessage {
  kind: "steering" | "followUp";
  /** 在同类队列中的下标；命令以 kind+index+text 寻址，列表变动后校验失败即拒绝。 */
  index: number;
  text: string;
  /** 该排队消息附带图片数（缺省/0 = 无图）；图片数据不进快照。 */
  imageCount?: number;
}

/** 团队状态条用的成员行（只含 teammate；Lead 由 TeamLeadSummary 单独下发）。 */
/** 成员最近一次工具步骤（看板时间线用；只保留最近若干条，不持久化）。 */
export interface TeamMemberActivityStep {
  tool: string;
  detail?: string;
  status: "running" | "done" | "error" | "aborted";
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  /** Pi 的工具调用 id：并行同名工具按它精确收口。 */
  toolCallId?: string;
}

/** 成员的实时活动摘要：工具步骤、token/上下文、当前任务由快照派生。 */
export interface TeamMemberActivity {
  steps: number;
  startedAt?: number;
  lastActiveAt?: number;
  currentTool?: string;
  currentDetail?: string;
  recent: TeamMemberActivityStep[];
  tokens?: number;
  cost?: number;
  contextPercent?: number;
}

/** 任务板的只读视图（owner 名已解析、ready/writeScopeWarnings 已派生）。 */
export interface TeamTaskSummary {
  id: string;
  revision: number;
  subject: string;
  status: "pending" | "in_progress" | "completed";
  ownerName?: string;
  blockedBy: string[];
  writeScopes: string[];
  ready: boolean;
  writeScopeWarnings: string[];
}

/** 成员最近一次「回报」：子会话最后一条 assistant 文本（截断后进快照，不持久化）。 */
export interface TeamMemberReport {
  text: string;
  at: number;
}

/**
 * 成员回合的卡点：权限请求被拒 / 被访问模式拦截 / 等待审批超时 / 仍在等审批。
 * 取消（成员或团队被停止）不算卡点，归入结算的 aborted 结局。
 */
export interface TeamMemberBlocker {
  kind: "permission-denied" | "permission-mode" | "permission-timeout" | "permission-pending";
  toolName: string;
  summary: string;
}

/**
 * 成员一个回合的结算（每成员每回合一条，有界）：基于 `agent_settled` 派生，
 * 写进 Lead 会话日志（`pidesktop-team` custom entry，kind=settled），并经
 * `team_wait` 事件 / `team_list` 成员行 / Lead 收件箱消息三条路径之一送达模型。
 * 成员回合结束与任务验收分别判定：这里只报告「回合怎么结束的」，不替 Lead 验收任务。
 */
export interface TeamMemberSettlement {
  /** `memberId:turnSeq`，Lead 侧去重用。 */
  id: string;
  memberName: string;
  /** completed = 模型自然结束；failed = 回合报错；aborted = 用户/Lead 停止或成员被中断。 */
  outcome: "completed" | "failed" | "aborted";
  /** 最后一条 assistant 文本（短结论，截断）；失败时为空。 */
  summary?: string;
  /** 成员当前 in_progress 的任务 id（已知任务）。 */
  taskIds: string[];
  /** 成员在结论里明确提到、或本回合用 write/edit 写出的工作区相对路径（去重、有界）。 */
  artifacts: string[];
  /** 卡点（见 TeamMemberBlocker）。 */
  blocker?: TeamMemberBlocker;
  /** 本回合成员是否已主动 team_send 给 Lead（已汇报的正文不再重复投递）。 */
  reported: boolean;
  error?: string;
  at: number;
}

/** 团队通信记录（内存环形缓冲，重启清空；完整正文仍在会话日志里）。 */
export interface TeamMessageSummary {
  id: string;
  sender: string;
  target: string;
  text: string;
  at: number;
  /** 发给 lead = 回报；lead 发出 = 指派；成员互发 = 私信。 */
  kind: "report" | "assign" | "direct";
}

/** Lead 会话的团队级汇总（全屏编队的图根节点与汇总条用）。 */
export interface TeamLeadSummary {
  model?: string;
  status: "running" | "inactive";
  tokens?: number;
  cost?: number;
  steps?: number;
  contextPercent?: number;
}

export interface TeamMemberSummary {
  name: string;
  /** stopping = 停止已受理、等待 agent_settled 或资源回收；只有收尾后才回到 inactive。 */
  status: "running" | "inactive" | "provisioning" | "failed" | "stopping";
  description?: string;
  /** 命中的自定义子智能体定义名（inherit 模式缺省）。 */
  subagent?: string;
  /** 运行来源：缺省（Pi 子会话）不带这项；`codex` / `antigravity` = 外部 CLI 运行时成员（看板据此标注来源）。 */
  backend?: "codex" | "antigravity";
  color?: string;
  /** failed 时的原因（渲染端 title 展示）。 */
  error?: string;
  /** 子会话 id（完整记录按此对齐）；冷恢复前也可用。 */
  sessionId?: string;
  /** 子会话 JSONL 路径（delegations/teams 下，供完整记录读取）。 */
  sessionFile?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  /** 当前/最近认领的任务（看板用）。 */
  taskId?: string;
  taskSubject?: string;
  activity?: TeamMemberActivity;
  /** 最近一次 assistant 文本（卡片「最新回报」用）。 */
  lastReport?: TeamMemberReport;
  /** 最近一个回合的结算（旧会话缺省）。 */
  settlement?: TeamMemberSettlement;
}

/** 停止某成员时的受理状态：只有 delivered 才代表本次请求被真正处理。 */
export type TeamStopStatus = "delivered" | "idle" | "unbound" | "completed" | "unknown";

/** 按成员名或任务 id 停止的受理回执（渲染端据此提示「正在停止 / 没活跃执行」）。 */
export interface TeamStopResult {
  target: "member" | "task";
  value: string;
  status: TeamStopStatus;
  memberName?: string;
  taskId?: string;
  message: string;
}

/** 激活会话的团队快照：成员 + 运行计数 + 任务板 + 编队页数据。没有成员时缺省（渲染端不显示状态条）。 */
export interface TeamSnapshot {
  members: TeamMemberSummary[];
  running: number;
  /** 已受理停止、尚在收尾的成员数；停止按钮在 running + stopping 都为 0 时置灰。 */
  stopping?: number;
  /** 共享任务板的只读视图；旧快照可能没有。 */
  tasks?: TeamTaskSummary[];
  /** Lead 的团队级汇总；旧快照没有。 */
  lead?: TeamLeadSummary;
  /** 最近 80 条团队消息（旧→新，仅本次运行）；旧快照没有。 */
  messages?: TeamMessageSummary[];
}

export interface RuntimeSnapshot {
  /** 推送序号（utility 单调递增）：renderer/main 用它丢弃重复补丁并检测丢帧。 */
  revision?: number;
  workspace?: string;
  /** 激活会话工作区缺失时的只读原因（存在时所有写入入口与发送均被拒绝）。 */
  readOnlyReason?: string;
  /** 当前工作区的 git 分支（非 git 项目或缺省为空时不提供）。 */
  gitBranch?: string;
  agentId: string;
  agentName: string;
  sessionId?: string;
  sessionFile?: string;
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
  busy: boolean;
  status: string;
  turnTiming?: TurnTiming;
  /** 激活会话的待发送队列；空闲会话为空数组。 */
  queuedMessages: QueuedMessage[];
  /** 激活会话的上下文占用估算；无会话或模型窗口未知时缺省。 */
  contextUsage?: ContextUsage;
  /** 激活会话的 dsh 风格性能统计（输入框下方状态行）。 */
  speedStats?: SpeedStats;
  /** 激活会话是否处于计划模式（先产出计划、审查批准后才实施）。 */
  planMode?: boolean;
  /** 激活会话是否开了电脑控制模式（computer_* 工具已注入，可操作桌面窗口）。 */
  computerMode?: boolean;
  /** 激活会话是否开了团队模式（team_* 工具已注入）。 */
  teamMode?: boolean;
  /** 激活会话的团队成员状态（无成员时缺省）。 */
  team?: TeamSnapshot;
  messages: ChatMessage[];
  executions: ToolExecution[];
  backgroundProcesses: BackgroundProcess[];
  sessions: SessionSummary[];
  recentWorkspaces: RecentWorkspace[];
  /** 已配置的工作区分组列表（含运行时派生 `homeWorkspace`）。 */
  workspaceGroups?: WorkspaceGroup[];
}

/**
 * 分屏格子的会话级快照：渲染端同时展示多个会话时，非激活（parked 但被
 * watch 的）会话通过 `session.state` 推送获得与 RuntimeSnapshot 同构的会话
 * 字段；激活会话仍走完整 `state` 推送（两通道字段一致，渲染端按 sessionId
 * 归一）。构建逻辑见 pi-runtime 的 `paneSnapshotFrom`（snapshot() 复用它）。
 */
export interface SessionPaneSnapshot {
  /** 该格子的推送序号（utility 单调递增，会话级）。 */
  revision?: number;
  sessionId?: string;
  sessionFile?: string;
  /** 该会话的工作区（record 捕获值）：格子的发送/@提及/附件据此判断。 */
  workspace?: string;
  /** 该会话的归属助手（跨助手分屏的徽标/资源判断）。 */
  agentId?: string;
  agentName?: string;
  /** 该会话工作区缺失时的只读原因。 */
  readOnlyReason?: string;
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
  busy: boolean;
  status: string;
  turnTiming?: TurnTiming;
  queuedMessages: QueuedMessage[];
  contextUsage?: ContextUsage;
  speedStats?: SpeedStats;
  planMode?: boolean;
  /** 该会话是否开了电脑控制模式（computer_* 工具注入状态）。 */
  computerMode?: boolean;
  /** 该会话是否开了团队模式（team_* 工具注入状态）。 */
  teamMode?: boolean;
  /** 该会话的团队成员状态；无成员时缺省。 */
  team?: TeamSnapshot;
  messages: ChatMessage[];
  executions: ToolExecution[];
}

/**
 * 高频状态推送的增量补丁（`state.patch` / `session.state.patch`）。
 *
 * 为什么需要它：`state` 每帧都带完整消息与执行数组，长会话（实测单文件 45MB、
 * 可见消息 13.5MB）在 20fps 流式推送下等于每帧结构化克隆十几 MB——utility→main→
 * renderer 两次深拷贝再加 GC，完全吃掉一两个核。事实上流式期间只有最后一条
 * 消息在变、最多再加一条执行记录；这里把「变了的字段」按引用差量下发，未变的
 * 历史消息/图片/工具输出不再重复过 IPC。
 */
export interface ChatMessagesPatch {
  /** 全量替换（压缩、分支切换等无法用尾差量表达的结构变化）。 */
  reset?: ChatMessage[];
  /** 尾部追加（新用户消息、流式消息开始）。 */
  append?: ChatMessage[];
  /** 保留前 N 条，其余丢弃（再生成截断）。 */
  truncateTo?: number;
  /** 从下标 replaceFrom 起替换到结尾（流式消息逐帧增长 / 消息落定）。 */
  replaceFrom?: number;
  items?: ChatMessage[];
}

export interface ToolExecutionsPatch {
  /** 全量替换（会话打开、批量恢复）。 */
  reset?: ToolExecution[];
  /** 新增或内容变化的执行记录（按 id 覆盖）。 */
  upsert?: ToolExecution[];
  /** 被移除的执行记录 id。 */
  remove?: string[];
}

/** 除 messages/executions 之外的快照字段；只下发发生变化的键。 */
export type RuntimeSnapshotFieldsPatch = Partial<Omit<RuntimeSnapshot, "messages" | "executions">>;
export type SessionPaneFieldsPatch = Partial<Omit<SessionPaneSnapshot, "messages" | "executions">>;

export interface RuntimeStatePatch {
  type: "state.patch";
  snapshot: RuntimeSnapshotFieldsPatch;
  messages?: ChatMessagesPatch;
  executions?: ToolExecutionsPatch;
}

/**
 * 切回旧会话的**定向增量帧**（A→B→A 的第二跳）。
 *
 * 为什么不能复用 `state.patch`：普通补丁的底座永远是「当前 active 会话的上一帧」，
 * 而切回时底座是**目标会话自己**的旧基线；并且 `revision` 是跨会话共享的全局发帧
 * 序号——A 从旧基线恢复出来的合法新序号会跨过 B 用掉的那几个，`revision` 完全
 * 可能 > `baseRevision + 1`。所以「基线是否匹配」只能由 `baseRevision` 这一个令牌
 * 判定：接收方必须有该 `sessionId` 的基线、且 revision 精确等于 `baseRevision`，
 * 否则必须发 `state.recover` 走定向全量恢复——不猜测、不部分应用。
 *
 * 语义边界：这个帧**只**用于切回（`sessionId` 与接收方当前 active 不同）；同一
 * 会话的高频更新继续走 `state.patch`（那里的 revision 必须严格连号）。
 */
export interface RuntimeResumePatch {
  type: "state.resume.patch";
  /** 目标会话（切回的那个）：接收方按它挑基线，并据此切换当前 active 会话。 */
  sessionId: string;
  /** 目标会话在**接收方**基线上的精确 revision（不是「当前 active 的 revision + 1」）。 */
  baseRevision: number;
  /** 变化的标量字段（总带 `sessionId` 与新分配的全局 `revision`）。 */
  snapshot: RuntimeSnapshotFieldsPatch;
  messages?: ChatMessagesPatch;
  executions?: ToolExecutionsPatch;
}

export interface SessionStatePatch {
  type: "session.state.patch";
  snapshot: SessionPaneFieldsPatch;
  messages?: ChatMessagesPatch;
  executions?: ToolExecutionsPatch;
}


export interface ExecutionPrincipal {
  kind: "root-agent" | "subagent";
  sessionId: string;
  parentSessionId?: string;
  agentId?: string;
  toolCallId?: string;
  /**
   * 团队成员的权限请求：sessionId 仍是 owner（Lead）会话，审批卡按 owner 会话路由；
   * memberId 是不可复用的成员子会话 id（名字永不复用，但 id 才是授权隔离键），
   * 「本次会话允许」的长期授权按成员隔离，取消也可按成员精确取消。
   */
  team?: { leadSessionId: string; memberId: string; memberName: string };
  /**
   * Personal Agent 后台派发任务的权限转发元信息：
   * 后台工作区助手在 `workspace` 等受限模式下命中权限门时，携带来源任务/助手/工作区
   * 与回传目标，供主进程 ImGateway 与桌面端共同弹出带来源标签的审批卡（先到先得）。
   */
  dispatch?: {
    taskId: string;
    taskName: string;
    agentName: string;
    workspace: string;
    replySessionId: string;
    imSessionKey?: string;
  };
}

export interface PermissionRequest {
  id: string;
  toolName: string;
  summary: string;
  args: unknown;
  risk: "write" | "command" | "outside-workspace" | "browse" | "desktop" | "ssh";
  principal: ExecutionPrincipal;
  /** 桌面控制（computer_*）目标应用元信息；存在时审批卡展示真实应用图标并提供「始终允许 / 始终禁止」选项。 */
  desktopApp?: ComputerAppSubject;
}

export type PermissionDecision = "allow-once" | "allow-session" | "allow-always" | "deny" | "deny-always";

/** ask_question 的单个问题；type=single/multiple 时附带选项，渲染端另提供自定义输入。 */
export interface QuestionItem {
  text: string;
  type: "text" | "single" | "multiple";
  options: string[];
  /** 可选 markdown 详情（如计划审查展示计划全文），渲染在题目文本与选项之间；缺省不渲染。 */
  detail?: string;
  /**
   * 移交出口（计划审查专用）：值为 options 中某一选项的原文。渲染端点选该选项时
   * 不立即提交，而是先展开实施模型选择，确认后连同 question.resolve.model 一起提交。
   * ask_question 永不设置该字段。
   */
  handoffOption?: string;
  /**
   * 意见出口（计划审查专用）：值为 options 中某一选项的原文。渲染端点选该选项时
   * 不立即提交，而是展开一个修改意见输入行；确认后以输入文本作为答案提交，留空
   * 则回落为该选项原文。ask_question 永不设置该字段。
   */
  feedbackOption?: string;
}

/** ask_question 工具发给渲染端的提问请求；answers 缺省即视为用户取消。 */
export interface QuestionRequest {
  id: string;
  sessionId: string;
  toolCallId: string;
  questions: QuestionItem[];
}

/**
 * Codex App Server 受监管子进程（utility ⇄ main）。
 *
 * 为什么进程归 main：进程树回收、应用退出/utility 崩溃后的孤儿清理都只有主进程做得到；
 * utility 只做协议语义（JSONL 解析、握手、回合路由），它拿不到也不需要拿到子进程句柄。
 *
 * 传输只走 stdio（不监听端口、不暴露网络）：stdout/stderr 由 main 解码后原样转发，
 * 任务正文只经 stdin 的 JSONL 帧传递。`handle` 由 utility 生成、绑定到这条进程；
 * 停止/超时之后的迟到帧按 handle 丢弃，重建 runtime 后旧 handle 一律不可达。
 */
export type CodexProcessEvent =
  /** app-server 的 stdout（JSONL 文本；main 已按 UTF-8 跨块解码）。 */
  | { kind: "stdout"; text: string }
  /** app-server 的 stderr（诊断用，只保留尾部）。 */
  | { kind: "stderr"; text: string }
  /** 进程结束（含 spawn 失败）；一进程只会收到一次。 */
  | { kind: "exit"; code: number | null; signal?: string; error?: string };

/** 启动一条 Codex 进程的受限入参（参数由适配器构造，main 会再校验一次）。 */
export interface CodexProcessStartOptions {
  /** Codex 本地可执行文件的绝对路径（`codex.exe` / npm `codex.cmd` / POSIX 入口）。 */
  executable: string;
  /** 只允许 `app-server`（可带 -c/--enable/--disable 覆盖）或 `--version` 探测。 */
  args: string[];
  /** 成员绑定的工作区（绝对路径）。 */
  cwd: string;
}

/**
 * Antigravity CLI（`agy acp`）受监管子进程（utility ⇄ main）。
 * 与 Codex 进程桥同构：进程树生命周期、utility 崩溃与退出孤儿清理均在 main 进程监管，
 * utility 只持有按 handle 隔离的 stdio 帧流。
 */
export type AntigravityProcessEvent =
  | { kind: "stdout"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "exit"; code: number | null; signal?: string; error?: string };

/** 启动一条 Antigravity CLI 进程的受限入参（main 会按白名单再校验一次）。 */
export interface AntigravityProcessStartOptions {
  /** `agy` 本地可执行文件的绝对路径（`agy.exe` / `agy.cmd` / POSIX `agy`）。 */
  executable: string;
  /** 只允许 `acp`（带白名单安全开关，绝不允许 `--dangerously-skip-permissions`）或 `--version`。 */
  args: string[];
  /** 会话/成员绑定的工作区（绝对路径）。 */
  cwd: string;
}

export type RuntimeCommand =
  /** bundledSkillsDir / bundledSubagentsDir / bundledGalleryDir：随安装包分发的内置资产目录（
   * <安装目录>/skills、subagents、gallery，dev 下为仓库 resources/ 下同名目录），
   * 由主进程解析（utility 进程无 Electron API）；缺省/不存在时该来源不参与扫描。
   * bundledToolsDir：内置 fd / rg 二进制目录（<安装目录>/tools），utility 侧同步到
   * <agentDir>/bin 供 Pi 的 find / grep 使用——内网机器下载不到它们。 */
  | { type: "initialize"; settings: DesktopSettings; apiKeys: Record<string, string>; bundledSkillsDir?: string; bundledSubagentsDir?: string; bundledToolsDir?: string; bundledGalleryDir?: string; runtimeEnv?: RuntimePackRuntimeBridge }
  | { type: "workspace.open"; path: string }
  /** 仅从最近工作区列表移除，不碰任何会话；当前工作区被 forget 时回落到最近一个存在的工作区。 */
  | { type: "workspace.forget"; path: string }
  /** 新增或更新工作区分组（单归属，自动从旧组剥离新迁入的成员工作区）。 */
  | { type: "workspace.group.save"; group: WorkspaceGroupDraft }
  /** 非破坏性删除工作区分组（只解除分组关系，不删除本地代码目录、单仓会话或单仓记忆）。 */
  | { type: "workspace.group.delete"; groupId: string }
  /** 将指定工作区快速归入某分组（groupId 省略/为空 = 移出为未分组）。 */
  | { type: "workspace.group.assign"; workspace: string; groupId?: string }
  /** 在指定分组的分组级会话主目录下新建或打开分组级会话。 */
  | { type: "workspace.group.newSession"; groupId: string; agentId?: string; requestId?: string; activate?: boolean }
  /** 用户经桌面侧边栏编辑器手动保存了工作区文件：通知同工作区的活跃会话标记未读变更，供下次提问尾部提醒与写入防覆盖门禁使用。 */
  | { type: "workspace.fileEdited"; workspace: string; relativePath: string }
  /** agentId 缺省 = 当前助手；归档助手不能作为显式目标。activate=false 时在后台创建会话，不抢桌面焦点与工作区。 */
  | { type: "session.new"; workspace?: string; agentId?: string; /** 可选的请求标识，用于等待创建结果。 */ requestId?: string; activate?: boolean }
  /** 取消尚未完成的带 requestId 的 session.new；不删除已创建的会话。 */
  | { type: "session.cancel-new"; requestId: string }
  /** activate=false（分屏启动恢复的背景格）：创建 record 但不激活——全局镜像
   * 与 state 通道保持焦点格，格子数据走 session.state（watch 已先行排队）。 */
  | { type: "session.open"; path: string; workspace?: string; agentId?: string; activate?: boolean }
  /** 点击桌面通知等外部入口按 sessionId 聚焦会话（live 优先，未命中则按 id 查找磁盘会话并打开）。 */
  | { type: "session.focus"; sessionId: string; silent?: boolean }
  /** 会话全文检索（全助手会话，user/assistant 正文）。结果经
   *  session.search-result 推送；requestId 用于丢弃过期查询。 */
  | { type: "session.search"; requestId: string; query: string; /** 是否把自动化运行会话纳入检索；缺省 false（与话题列表默认隐藏同口径）。 */ showAutomation?: boolean }
  /** 上下文中心（会话成分页）的按需拉取；结果经 session.inspect-result 推送。
   *  requestId 丢弃过期结果（切会话/连点刷新时），sessionId 缺省 = 激活会话。 */
  | { type: "session.inspect"; requestId: string; sessionId?: string }
  | { type: "session.rename"; path: string; title: string }
  | { type: "session.pin"; path: string; pinned: boolean }
  /** 软归档 / 取消归档。paths 长度 1 即单条；批量与单条共用一条命令，避免
   *  批量场景下逐条 refreshSessions（列表重建是磁盘扫描，代价高）。 */
  | { type: "session.archive"; paths: string[]; archived: boolean }
  | { type: "session.delete"; path: string }
  /** 批量硬删（归档区清理出口）。单条删除仍走 session.delete（语义不变）。 */
  | { type: "session.deleteMany"; paths: string[] }
  | { type: "session.prompt"; text: string; attachments?: PromptAttachment[]; sessionId?: string; directWorkspace?: string }
  /**
   * 斜杠调用（Skill / 自定义命令，可多个混搭）：invocations 决定要展开什么，
   * text 是同时作为每个 Skill「用户要求」与每个命令 $ARGUMENTS 的共享文本
   * （单调用时沿用既有的 skill/command 展开语义与 marker，字节不变）。
   */
  | { type: "session.invoke"; invocations: SlashInvocation[]; text: string; attachments?: PromptAttachment[]; sessionId?: string }
  | { type: "session.regenerate"; text: string; timestamp?: number; invocations?: SlashInvocation[]; attachments?: PromptAttachment[]; sessionId?: string }
  /** 非破坏性节点分叉：从指定 user 之前或 assistant 之后复制生成新会话文件，母会话原封不动。 */
  | { type: "session.fork"; sessionId?: string; targetRole: "user" | "assistant"; timestamp?: number; text?: string; invocations?: SlashInvocation[]; turnIndex?: number; title?: string; activate?: boolean; requestId?: string }
  | { type: "session.compact"; instructions?: string; sessionId?: string }
  | { type: "session.planMode"; enabled: boolean; sessionId?: string }
  | { type: "session.computerMode"; enabled: boolean; sessionId?: string }
  /** 会话级团队模式开关：决定 team_* 九个工具是否进入本会话的活动工具集（默认关；
   *  只在 session.new 显式继承）。关掉只撤工具，不停止已创建的成员——成员状态条
   *  仍显示并提供「全部停止」。 */
  | { type: "session.teamMode"; enabled: boolean; sessionId?: string }
  /** 停止本会话团队里所有正在跑的成员（只停当前回合，保留任务归属；排队指令与待审批一并清除）。 */
  | { type: "team.stopAll"; sessionId?: string }
  /** 用户以 Lead 身份给成员发消息（走 TeamRuntime.send，running 时步骤边界送达）。 */
  | { type: "team.send"; target: string; text: string; sessionId?: string }
  /** 停止一名成员，或停止某条任务绑定的成员（name / taskId 二选一）；受理后成员进入 stopping，收尾后回 inactive。 */
  | { type: "team.interrupt"; name?: string; taskId?: string; sessionId?: string }
  | { type: "session.abort"; sessionId?: string }
  /** 任务面板按命令停止：只终止一条正在执行的 bash/powershell 调用（杀进程树），
   * 不中止整个会话——工具以错误结果收场供模型继续本轮。executionId 即
   * ToolExecution.id（Pi toolCallId）。 */
  | { type: "session.killExecution"; sessionId?: string; executionId: string }
  | { type: "session.queue.add"; text: string; invocations?: SlashInvocation[]; attachments?: PromptAttachment[]; sessionId?: string; /** 可选：需要等待 utility 接收结果的调用方使用。 */ requestId?: string }
  | { type: "session.queue.sendNow"; kind: QueuedMessage["kind"]; index: number; text: string; sessionId?: string }
  | { type: "session.queue.remove"; kind: QueuedMessage["kind"]; index: number; text: string; sessionId?: string }
  /** 分屏：渲染端注册/注销某会话为“正在渲染”（watched）。watched 会话豁免空闲
   * 驱逐、流式事件改走 session.state 推送、不设侧栏终端圆点；首次 watch 立即
   * 推送一次全量 session.state 供水合。hidden=true 是“注册但暂停推送”模式
   * （最大化时其余格子）：保留驱逐豁免与圆点语义，只停 session.state 流，
   * 从 hidden 切回可见时主进程补推一帧水合。 */
  | { type: "session.watch"; sessionId: string; watch: boolean; hidden?: boolean }
  /** 渲染端重载/启动水合后请求一次全量状态（激活会话 + 所有 watched 分屏格）：
   *  补上订阅建立前错过的增量帧，并重置补丁基线。 */
  | { type: "state.sync" }
  /** 只读会话的工作区目录可用性轻量复检：仅在 readOnlyReason 实际变化时推送补丁，不重置任何会话基线。 */
  | { type: "workspace.recheck"; sessionId?: string }
  /**
   * 定向全量恢复（`state.resume.patch` 的基线缺失/不匹配/补丁无法应用时由 main 或
   * 渲染端请求）：只对**仍 live 且仍是当前 active** 的目标回一帧 `state.recovery`
   * （带新分配的全局 revision，并重置目标会话的 active 基线）。目标已经切走时
   * 不回帧——旧恢复帧会被接收方按 requestId/sessionId 丢弃；也绝不广播别的会话。
   */
  | { type: "state.recover"; sessionId: string; requestId: string }
  /** 不切换工作区；openSession=false 只改默认助手（automation.run.open 使用）。 */
  | { type: "agent.select"; agentId: string; openSession?: boolean }
  | { type: "agent.save"; agent: AgentProfile }
  | { type: "agent.archive"; agentId: string; archived: boolean }
  | { type: "settings.save"; settings: Pick<DesktopSettings, "model" | "thinkingLevel" | "accessMode" | "appearance" | "browser" | "computer" | "ssh" | "jev" | "defaultWorkspace" | "shortcuts" | "compaction" | "pastedTextFold"> }
  /**
   * 渲染端上报的界面主题快照（只在模式/壁纸/色板变化时发，JSON 去重）。主进程不
   * 读它、不落盘（`updateSettings` 的空 diff 分支直接返回），只透传给 utility 的
   * 内存镜像；utility 用它给 Div 气泡提示词补一行「当前界面主题」。
   */
  | { type: "ui.themeContext"; context: UiThemeContext }
  | { type: "model.select"; provider: string; id: string; sessionId?: string }
  | { type: "thinking.select"; level: ThinkingLevel; sessionId?: string }
  | { type: "auth.set"; provider: string; apiKey: string }
  | { type: "provider.save"; provider: ProviderSettings; apiKey?: string }
  | { type: "provider.models.save"; provider: ProviderSettings }
  | { type: "provider.delete"; providerId: string }
  | { type: "provider.models.fetch"; providerId: string; baseUrl: string; apiKey?: string }
  | { type: "provider.models.refresh"; providerId: string }
  | { type: "vision.save"; vision: VisionSettings }
  /** Jev 配置 + 可选新密钥（密钥落 credentials.json，配置落 settings.json）。 */
  | { type: "jev.save"; jev: JevSettings; apiKey?: string }
  | { type: "jev.clearKey" }
  /**
   * 测一下能不能真的连上 TypeSafe：发一次**真实的**决策请求（固定两个选项的 choice
   * 问法），只读、不碰任何页面。刻意**不要求先启用 Jev**——否则用户会卡在
   * 「不启用不能测、不测不敢启用」的死循环里。配置与密钥都取自设置页的**草稿值**
   * （尚未保存的也必须能测），草稿为空时回落已保存值。
   */
  | { type: "jev.test"; baseUrl?: string; model?: string; apiKey?: string }
  /**
   * Codex CLI 接入配置（原子替换整份配置）。走独立命令而不是 settings.save 的一个键：
   * 这条命令是这份配置的**唯一**写入口，日常保存其它设置（settings.save）碰不到它。
   */
  | { type: "codex.settings.save"; codex: CodexCliSettings }
  /**
   * 测试 Codex 连接：只握手 + 读登录状态（**不建线程、不跑模型、不改配置**）。
   * 用表单里的**草稿配置**（尚未保存也能测），`requestId` 用于丢弃迟到/过期回执。
   */
  | { type: "codex.connection.test"; requestId: string; codex?: CodexCliSettings }
  /**
   * Antigravity CLI 接入配置（原子替换整份配置）。走独立命令而不是 settings.save 的一个键：
   * 这条命令是这份配置的**唯一**写入口，日常保存其它设置（settings.save）碰不到它。
   */
  | { type: "antigravity.settings.save"; antigravity: AntigravityCliSettings }
  /**
   * 测试 Antigravity CLI 连接：initialize + 建会话后立即关闭（**不发 prompt、不跑模型、不改配置**）。
   * 用表单里的**草稿配置**（尚未保存也能测），`requestId` 用于丢弃迟到/过期回执。
   */
  | { type: "antigravity.connection.test"; requestId: string; antigravity?: AntigravityCliSettings }
  | { type: "memory.save"; memory: MemorySettings }
  | {
      type: "memory.create";
      kind: MemoryKind;
      title: string;
      body: string;
      evidence: string;
      rejected?: string;
      anchors?: string[];
      keywords?: string[];
      pinned?: boolean;
      library?: MemoryLibrary;
      agentId?: string;
      workspace?: string;
      groupId?: string;
      sessionId?: string;
      force?: boolean;
    }
  | {
      type: "memory.update";
      id: string;
      kind?: MemoryKind;
      title?: string;
      body?: string;
      evidence?: string;
      rejected?: string;
      anchors?: string[];
      keywords?: string[];
      pinned?: boolean;
      status?: MemoryStatus;
      library?: MemoryLibrary;
      agentId?: string;
      workspace?: string;
      groupId?: string;
    }
  | {
      type: "memory.delete";
      id: string;
      permanent?: boolean;
      library?: MemoryLibrary;
      agentId?: string;
      workspace?: string;
      groupId?: string;
    }
  /** 记忆中心预览「模型实际看到的索引快照」（结果经 memory.index-preview 推送）。 */
  | { type: "memory.indexPreview" }
  /** 记忆中心「健康」页：失效代码锚点、长期零命中、重复候选与预算压力。 */
  | { type: "memory.health" }
  /** 记忆中心总览：所有项目库、分组库与助手库的条目、索引快照与健康检查。 */
  | { type: "memory.overview" }
  /** 导出指定库或当前可见库为可读 Markdown（结果经 memory.export-result 推送）。 */
  | { type: "memory.export"; library?: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string }
  /** 查询内置自动记忆整理的运行状态与可撤销批次记录。 */
  | { type: "memory.organize.status" }
  /** 手动立即执行内置记忆整理（指定单个库，或省略目标整理全部库）。 */
  | { type: "memory.organize.run"; library?: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string; forceLlm?: boolean }
  /** 无损撤销最近某次内置记忆整理批次（恢复归档/取代/修改/取消置顶条目）。 */
  | { type: "memory.organize.undo"; batchId: string }
  | { type: "subagent.save"; subagent: SubagentDefinition; sessionId?: string }
  | { type: "subagent.delete"; id: string; scope: SubagentScope; sessionId?: string }
  /** 仅改内置子智能体的执行模型（内置定义本体只读）；model 缺省 = 回到继承默认模型。 */
  | { type: "subagent.model"; id: string; model?: { provider: string; id: string } }
  /** 仅改内置子智能体的思考等级（内置定义本体只读）；thinkingLevel 缺省 = 回到继承主会话档位。 */
  | { type: "subagent.thinking"; id: string; thinkingLevel?: ThinkingLevel }
  /** 仅改内置子智能体的运行后端（内置定义本体只读）；backend 缺省或 "pi" = 回到默认 Pi 内置子会话。 */
  | { type: "subagent.backend"; id: string; backend?: "pi" | "codex" | "antigravity" }
  /** 读取子代理完整记录（JSONL 转 ChatMessage[]，结果经 subagent.transcript-result 推送）。 */
  | { type: "subagent.transcript"; childSessionId: string; path: string; kind?: "subagent" | "team" }
  | { type: "appearance.save"; appearance: AppearanceSettings }
  /** 保存 MCP Server：original = 编辑前的位置（名称/作用域），用于作用域迁移与保留停用态。 */
  | { type: "mcp.server.save"; server: McpServerConfigDraft; original?: { name: string; scope: "project" | "group" | "global" }; sessionId?: string }
  /** 开始/重新打开 OAuth 授权（自动打开系统浏览器，回调落回应用后重连）。 */
  | { type: "mcp.server.auth"; name: string; sessionId?: string }
  /** 清除某个 server 已保存的 OAuth 凭据（client 注册信息 + token）。 */
  | { type: "mcp.server.auth.clear"; name: string; sessionId?: string }
  | { type: "mcp.server.toggle"; name: string; enabled: boolean; sessionId?: string }
  | { type: "mcp.server.delete"; name: string; scope: "project" | "group" | "global"; sessionId?: string }
  | { type: "hooks.save"; hook: HookRuleDraft; sessionId?: string }
  | { type: "hooks.toggle"; name: string; scope: "project" | "group" | "global"; enabled: boolean; sessionId?: string }
  | { type: "hooks.delete"; name: string; scope: "project" | "group" | "global"; sessionId?: string }
  | { type: "hooks.trust"; name: string; scope: "project" | "group" | "global"; trusted: boolean; sessionId?: string }
  | { type: "hooks.settings"; hooks: HooksSettings }
  /** 用样例上下文试跑一条钩子（面板“测试”按钮）；sample 是给 bash/拦截正则用的样例行。 */
  | { type: "hooks.run"; name: string; scope: "project" | "group" | "global"; sample?: string; sessionId?: string }
  /** 自定义斜杠命令管理：写/删命令目录下的 md 模板并刷新目录（不重建会话）。 */
  | { type: "command.save"; command: CommandDraft; sessionId?: string }
  | { type: "command.delete"; name: string; scope: "project" | "group" | "global"; sessionId?: string }
  | { type: "skill.toggle"; id: string; enabled: boolean }
  /** 按需读取 Skill 详情（SKILL.md 正文 + 附件清单），结果经 skill-detail 推送。 */
  | { type: "skill.inspect"; id: string }
  /** 按需预览 Skill 目录内的单个附件文件（安全相对路径），结果经 skill-file-preview 推送。 */
  | { type: "skill.inspect-file"; id: string; path: string }
  /** 在系统文件管理器中打开已知 Skill 所在目录（只认目录内 id，不接受任意路径）。 */
  | { type: "skill.reveal"; id: string }
  /** 将内置或共享 Skill 复制到用户全局目录 `<agentDir>/pidesktop-skills/<slug>` 以便安全自定义。 */
  | { type: "skill.fork"; id: string }
  /** 删除用户自建的全局或项目 Skill 目录（拒绝内置与共享目录），并同步清理商店账本与目录缓存。 */
  | { type: "skill.delete"; id: string }
  /** 按需拉取 Skill 调用次数与冷热统计（首次自动回填一次历史会话 JSONL）。 */
  | { type: "skill.usage.request"; days?: number; agentId?: string }
  /** 手动再次扫描历史会话 JSONL 补全 Skill 调用统计（幂等去重）。 */
  | { type: "skill.usage.backfill"; days?: number; agentId?: string }
  /** 清空 Skill 调用统计日志（不自动重新回填，避免清空后又立刻复原）。 */
  | { type: "skill.usage.clear"; days?: number; agentId?: string }
  // —— Skill 商店（SkillHub Open API）：浏览/搜索/详情/安装/卸载。结果**不走命令返回**
  // （runtime:send 永不 reject），全部以 {type:"skill-store-result", requestId, …} 推送回
  // 渲染端；requestId 由渲染端生成并原样带回，避免列表/详情/安装并发时状态串台。 ——
  // `source` 判别公开 SkillHub / 自建内网商店；`baseUrl` 由主进程在转发前注入
  // （utility 没有 Electron API，读不到 settings），渲染端不要自己填。
  | { type: "skill-store.list"; requestId: string; source: SkillStoreSource; baseUrl?: string; query: SkillStoreQuery; bypassCache?: boolean }
  | { type: "skill-store.top"; requestId: string; source: SkillStoreSource; baseUrl?: string; bypassCache?: boolean }
  | { type: "skill-store.categories"; requestId: string; source: SkillStoreSource; baseUrl?: string; bypassCache?: boolean }
  | { type: "skill-store.detail"; requestId: string; source: SkillStoreSource; baseUrl?: string; slug: string; version?: string; bypassCache?: boolean }
  /** 安装到指定作用域；目标目录已存在（同源或手工放置）时需 confirmReplace=true；异源同名目录需显式 allowSourceSwitch=true。 */
  | { type: "skill-store.install"; requestId: string; source: SkillStoreSource; baseUrl?: string; slug: string; scope: SkillStoreScope; version?: string; confirmReplace?: boolean; allowSourceSwitch?: boolean; keepBackup?: boolean }
  /** 只能卸载本商店账本记录在案的目录（不误删手工放置的同名 skill；异源安装拒绝卸载）。 */
  | { type: "skill-store.uninstall"; requestId: string; source: SkillStoreSource; baseUrl?: string; slug: string; scope: SkillStoreScope }
  /** 批量检查已安装技能在商店中的最新版本与变更说明。 */
  | { type: "skill-store.check-updates"; requestId: string; source: SkillStoreSource; baseUrl?: string; slugs?: string[] }
  /** 对比一个技能两个版本间的文件差异（目前内网 LanSkills 支持）。 */
  | { type: "skill-store.diff"; requestId: string; source: SkillStoreSource; baseUrl?: string; slug: string; fromVersion?: string; toVersion?: string }
  /** 内网商店地址保存/清除（主进程处理：落 settings.json + 回推结果，不转发 utility）。 */
  | { type: "skill-store.source.save"; requestId: string; baseUrl: string; name?: string }
  | { type: "skill-store.source.clear"; requestId: string }
  /** 内网商店连接测试（主进程补 baseUrl 后转发 utility，走 GET /api/v1/ping）。 */
  | { type: "skill-store.source.test"; requestId: string; baseUrl?: string }
  | { type: "background.kill"; id: string }
  | { type: "resources.reload" }
  /** 自动化定时任务与工作台派发：保存、删除、开关、手动运行、派发、队列取消、策略保存、转写预览。 */
  | { type: "automation.save"; task: AutomationTask }
  | { type: "automation.delete"; id: string; agentId?: string }
  | { type: "automation.toggle"; id: string; enabled: boolean; agentId?: string }
  | { type: "automation.run"; id: string; agentId?: string }
  /** 立即或延时派发一条一次性后台任务（工作台派发弹窗 / AI 派单入口）。 */
  | { type: "automation.dispatch"; input: AutomationDispatchInput }
  /** 批量派发多条后台任务（同一指令一键下发至多个工作区并发执行）。 */
  | { type: "automation.dispatch.batch"; inputs: AutomationDispatchInput[] }
  /** 取消队列中尚未开始执行的任务。 */
  | { type: "automation.queue.cancel"; taskId: string }
  /** 保存自动化工作台全局运行策略（并发上限、默认超时）。 */
  | { type: "automation.config.save"; config: Partial<AutomationConfig> }
  /** 停止某任务当前正在运行的后台会话（只对后台新会话有效；会话绑定任务 delivered 后不可停止）。 */
  | { type: "automation.stop"; id: string; agentId?: string }
  /** 运行记录「查看会话」：渲染端只发 runId；主进程负责查记录、跨角色切换、定位会话、激活/恢复。 */
  | { type: "automation.run.open"; runId: string }
  /** 工作台内就地预览某次运行（或活跃运行会话）的只读转写，无需离开工作台。 */
  | { type: "automation.run.transcript"; runId?: string; sessionId?: string; agentId?: string }
  /** 看板验收状态流转：通过归档（approved）或移回待验收（pending）。 */
  | { type: "automation.run.review"; runId: string; reviewState: "approved" | "pending" }
  /** 批量流转验收/已读状态（如「一键全部归档」「全部标为已读」「全部忽略」），单次原子写盘。 */
  | { type: "automation.run.review.batch"; runIds: string[]; reviewState: "approved" | "pending" }
  /** 看板打回续跑：在原后台会话追加修改意见继续执行新一轮，原记录标为 reworked。 */
  | { type: "automation.run.reject"; runId: string; feedback: string }
  /** 一键重试失败/中断/受阻的后台任务（优先在原会话带 recovery note 恢复续跑，按高优先级插队）。 */
  | { type: "automation.run.retry"; runId: string }
  /** 将收件箱中任意一次执行记录手动推送至外部 IM（如飞书）并附带可读产物。 */
  | { type: "automation.run.pushIm"; runId: string }
  /** 打开某条任务（或活跃后台执行队列条目）关联的会话：优先直连 live 会话，未命中再按磁盘恢复。 */
  | { type: "automation.session.open"; taskId: string; sessionId?: string; agentId?: string }
  | { type: "permission.resolve"; id: string; decision: PermissionDecision }
  /** 查询/撤销持久化桌面应用授权清单（落 `<agentDir>/computer-app-grants.json`，不进 settings.json）。 */
  | { type: "computer.appGrants.get" }
  | { type: "computer.appGrants.revoke"; appId: string }
  | { type: "computer.appGrants.clear" }
  /** 桌面控制后台画中画预览交互：在当前会话隐藏某窗口预览，或一键聚焦目标窗口。 */
  | { type: "computer.preview.dismiss"; sessionId: string; hwnd: number }
  | { type: "computer.preview.focus"; hwnd: number }
  /**
   * —— IM 通道（2026-11-12 飞书长连接 P1）——
   * 会话侧命令（main → utility）：网关只管路由与绑定，真正开/复用会话、投递
   * 提示词、中止回合都在 utility（会话文件、工具、权限、模型全在那儿）。
   * 结果经 `im.session.ready` / `im.turn` / `im.delta` 回推，**不转发渲染端**。
   */
  | {
    type: "im.session.ensure";
    requestId: string;
    /** 稳定会话键 `feishu:<channelId>:p2p:<open_id>`（写进 origin，供绑定与展示）。 */
    sessionKey: string;
    /** 新会话的标题（`<通道名> · <对方标识>`：飞书取 open_id 前 8 位，自定义通道用完整 peerId）。 */
    title: string;
    /** 已绑定的会话文件路径；文件不存在/打不开时自动新建（created=true）。 */
    sessionPath?: string;
    workspace?: string;
    agentId?: string;
    accessMode: AccessMode;
    approvalTimeoutMs?: number;
    /** Personal 模式下由唯一主通道发起的会话准备：直接复用/绑定个人总控共享主线。 */
    personalPrimary?: boolean;
    /** Personal 主通道收到 /new 后请求滚动全新主线，跳过旧 mainSessionPath 复用。 */
    freshMain?: boolean;
  }
  | { type: "im.prompt"; sessionId: string; text: string; attachments?: PromptAttachment[] }
  /** 运行中热插话：不打断当前回合，走 SDK steer 直接把补充要求注入正在执行的任务。 */
  | { type: "im.steer"; sessionId: string; text: string }
  /** 主进程 powerMonitor 锁屏/解锁信号（P3.3：锁屏时挂起桌面 GUI 工具，解锁后自动唤醒待解锁队列）。 */
  | { type: "system.screenLock"; locked: boolean }
  /** P3.4 手动触发/撤销/查询个人总控深度自治状态（压缩前刷盘 / 空闲记忆整理 / 前台速览）。 */
  | { type: "personal.autonomy.get" }
  | { type: "personal.flush.run" }
  | { type: "personal.dream.run" }
  | { type: "personal.dream.undo" }
  | { type: "im.abort"; sessionId: string }
  /** Personal Agent 模式配置（主进程落盘 + 重建 IM 单一入口，同时转发 utility 切换/恢复主线）。 */
  | { type: "personal.save"; settings: PersonalModeSettings }
  /** 新建个人总控会话：kind="main" 滚动全新主线并同步手机；缺省/"side" 开独立临时支线不改 mainSessionPath。 */
  | { type: "personal.newSession"; kind?: "main" | "side"; directAgentId?: string }
  /** 在 Personal 模式下从正在查看的后台任务会话切回个人总控主线（不动 IM 路由）。 */
  | { type: "personal.focusMain" }
  /** 暂停或恢复 Personal / 工作台后台调度（暂停期间冻结新排队任务启动，不打断运行中任务）。 */
  | { type: "personal.pause"; paused: boolean }
  /** 立即重试所有未送达的后台任务回报（Outbox）。 */
  | { type: "personal.callbacks.retry" }
  /** 立即将已完成的批次缓冲汇总回报给总控主线（不中断仍在运行的任务）。 */
  | { type: "personal.callbacks.flush"; batchId?: string }
  /** 审批或忽略观察模式（observe）生成的拟派单建议卡。 */
  | { type: "personal.proposal.resolve"; id: string; action: "approve" | "dismiss" }
  /** 回答后台助手通过 worker_report 抛出的待拍板问题（运行中直接 steer 注入，已结束则高优先级原会话续跑）。 */
  | { type: "personal.question.answer"; taskId?: string; runId?: string; answer: string }
  /** 查询个人总控已学习的派单偏好快照（不进 settings.json）。 */
  | { type: "personal.intel.get" }
  /** 重置个人总控已学习的派单偏好（清空 dispatch-stats.json，不改路由表与会话）。 */
  | { type: "personal.intel.reset" }
  /** 查询个人总控通过三键审批习得的持久放行规则。 */
  | { type: "personal.rules.get" }
  /** 撤销单条个人总控持久放行规则。 */
  | { type: "personal.rules.revoke"; id: string }
  /** 清空全部个人总控持久放行规则。 */
  | { type: "personal.rules.clear" }
  /** IM 通道设置（主进程独占：密钥落 credentials.json、配置落 settings.im；不转发 utility）。 */
  /** enabled = 总开关（设置页一次保存同时提交总闸与通道卡）；缺省保持现值。 */
  | { type: "im.channel.save"; requestId: string; channel: ImChannelConfig; appSecret?: string; enabled?: boolean }
  | { type: "im.channel.delete"; requestId: string; channelId: string }
  /** 测试连接：取 token + bot info（草稿值缺省回落到已保存配置）。 */
  | { type: "im.channel.test"; requestId: string; channelId: string; appId?: string; appSecret?: string; domain?: string }
  /** 请求当前通道状态（结果经 im.status 推送）。 */
  | { type: "im.status" }
  /** 入站 Webhook 网关设置（主进程独占：配置落 pidesktop-webhooks.json、密钥落 credentials.json）。 */
  | { type: "webhook.gateway.save"; requestId: string; enabled: boolean; host: WebhookHost; port: number }
  | { type: "webhook.rule.save"; requestId: string; rule: WebhookRule; secret?: string }
  | { type: "webhook.rule.delete"; requestId: string; ruleId: string }
  | { type: "webhook.status" }
  | { type: "webhook.deliveries"; limit?: number }
  | { type: "webhook.redeliver"; requestId: string; deliveryId: string }
  | { type: "webhook.simulate"; requestId: string; ruleId: string; eventType?: "push" | "merge_request" }
  /** 主进程 Webhook 网关验签过滤后下发给 utility（总控分诊 / 直连派单）的标准事件。 */
  | { type: "webhook.event"; rule: WebhookRule; event: WebhookNormalizedEvent }
  /** 移动端远程桥接设置（主进程独占：token/密钥落 credentials.json，配置落 settings.remote；不转发 utility）。 */
  | { type: "remote.settings.save"; requestId: string; remote: RemoteBridgeSettings; relayAccessKey?: string }
  | { type: "remote.token.rotate"; requestId: string }
  | { type: "remote.status" }
  | { type: "question.resolve"; id: string; answers?: string[]; /** 移交出口选定的实施模型（handoffOption 流程携带；ask_question 忽略）。 */ model?: { provider: string; id: string } }
  /** 回滚单条回复内指定文件的改动：按（文件 + 调用 id）定位快照，每文件取最早快照恢复；targets 可含多个文件。 */
  | { type: "checkpoint.rollback"; sessionId?: string; targets: CheckpointRollbackTarget[] }
  /** 用量统计：跨助手扫描会话 JSONL 聚合 token 用量；agentId 缺省=全部助手。 */
  | { type: "usage.stats.request"; agentId?: string }
  /** main 进程回传的浏览器自动化结果（响应 utility 的 browser-automation.request）。 */
  | { type: "browser-automation.result"; requestId: string; result: BrowserAutomationResult }
  /** main 进程通知 utility 暂停/恢复某会话的浏览器 RPC 超时计时（人工接管期间挂起计时）。 */
  | { type: "browser-automation.hold"; sessionKey: string; held: boolean }
  /** main 进程回传的 SSH 操作结果（响应 utility 的 ssh-automation.request）。 */
  | { type: "ssh-automation.result"; requestId: string; result: SshAutomationResult }
  /** main 进程回传的设计导出缩略图（响应 utility 的 design-snapshot.request）。 */
  | { type: "design-snapshot.result"; requestId: string; result: DesignSnapshotResult }
  /** main 进程受理 Codex 子进程启动（响应 codex.process.start；失败时带可读原因）。 */
  | { type: "codex.process.start-result"; requestId: string; ok: true; pid?: number }
  | { type: "codex.process.start-result"; requestId: string; ok: false; error: string }
  /** main 进程转发的 Codex 子进程事件（stdout/stderr/exit）；handle 由 utility 分配。 */
  | { type: "codex.process.event"; handle: string; event: CodexProcessEvent }
  /** main 进程受理 Antigravity 子进程启动（响应 antigravity.process.start；失败时带可读原因）。 */
  | { type: "antigravity.process.start-result"; requestId: string; ok: true; pid?: number }
  | { type: "antigravity.process.start-result"; requestId: string; ok: false; error: string }
  /** main 进程转发的 Antigravity 子进程事件（stdout/stderr/exit）；handle 由 utility 分配。 */
  | { type: "antigravity.process.event"; handle: string; event: AntigravityProcessEvent }
  // —— 日历与个人待办（全局跨会话） ——
  | { type: "calendar.todo.list" }
  | { type: "calendar.todo.create"; input: CalendarTodoCreateInput }
  | { type: "calendar.todo.update"; id: string; patch: CalendarTodoPatch }
  | { type: "calendar.todo.delete"; id: string }
  // —— 作品（Gallery）——
  /** 发布/更新作品（实体按钮与工具共用同一形状）：同「工作区+类型+入口」重复发布 = 更新；
   *  成功后推送全量 gallery.apps。人操作，不过 AI 权限门。 */
  | { type: "gallery.publish"; draft: GalleryDraftModel; sessionId?: string }
  | { type: "gallery.remove"; id: string }
  /** 改标题/描述/标签/启动命令/url/窗口偏好/排序/能力授权（patch 的非法字段被忽略；可选 cover 重新生成封面）。 */
  | { type: "gallery.update"; id: string; patch: Partial<GalleryAppModel>; cover?: string }
  /** 记录一次运行（lastRunAt + 清单重排）；真正的运行（开浏览器 tab）在渲染端。 */
  | { type: "gallery.run"; id: string }
  /** `.catapp` 分享导出预览（扫描文件数、体积、自动忽略与敏感文件）。 */
  | { type: "gallery.export.preview"; requestId: string; appId: string; rootMode?: GalleryExportRootMode }
  /** `.catapp` 分享打包并落盘到 outputPath。 */
  | { type: "gallery.export"; requestId: string; options: GalleryExportOptions; outputPath: string }
  /** `.catapp` 只读安全预检（不落盘，返回清单/封面/权限/冲突）。 */
  | { type: "gallery.import.inspect"; requestId: string; packagePath: string; marketBaseUrl?: string }
  /** `.catapp` 原子导入落盘到托管目录 `<agentDir>/pidesktop-gallery/apps/<id>/`（含可选依赖自动安装）。 */
  | { type: "gallery.import.commit"; requestId: string; options: GalleryImportCommitOptions }
  /** 中途取消正在执行的 `.catapp` 导入或依赖安装（不入串行队列，立即回收进程树）。 */
  | { type: "gallery.import.cancel"; requestId: string }
  /** 对已安装的托管作品重新执行安装期依赖安装（如 `npm install` / `pip install`）。 */
  | { type: "gallery.setup.run"; requestId: string; appId: string; commandOverride?: string }
  /** 将托管作品或内置作品派生复制到指定目录，成为可自由二次开发的本地作品。 */
  | { type: "gallery.fork"; requestId: string; appId: string; targetParentDir: string }
  // —— 自定义作品市场（内网/外网通用，与内网 Skill 商店同构）——
  | GalleryMarketCommand
  // —— 自定义主题商店（与作品市场共用服务端，以 /themes 与 /api/v1/themes/* 区分）——
  | ThemeMarketCommand
  // —— 面板作品 AI / 记忆底座桥接（main → utility，不入会话串行队列）——
  | { type: "panel.ai.request"; requestId: string; appId: string; request: PanelAiRequest }
  | { type: "panel.ai.cancel"; requestId: string }
  | { type: "panel.memory.request"; requestId: string; appId: string; workspace: string; request: PanelMemoryRequest }
  /** 应用退出时的优雅关停信号（main → utility，不入串行队列）：回收全部活跃会话、MCP 子进程、SQLite 与 Python Worker。 */
  | { type: "runtime.shutdown" }
  /** 运行时扩展包变更后的热同步（main → utility，不入串行队列）：原地刷新 PATH / bash 兜底 / Python 探测。 */
  | { type: "runtime-pack.updated"; runtimeEnv: RuntimePackRuntimeBridge }
  // —— 内网自动更新（PkgStore）与独立运行时扩展包（主进程独占）——
  | IntranetUpdateCommand;

export type RuntimeMessage =
  | { type: "catalog"; models: ModelOption[]; providers: ProviderOption[] }
  | { type: "custom-models"; providerId: string; models: ProviderModelSettings[] }
  | { type: "custom-model-error"; providerId: string; message: string }
  | { type: "models-refreshed"; providerId: string }
  | { type: "models-refresh-error"; providerId: string; message: string }
  /** Jev 「测试连接」结果：ok=true 时带实际回答的模型与延迟，ok=false 时带可行动错误。 */
  | { type: "jev-test-result"; ok: boolean; message: string; model?: string; latencyMs?: number }
  /** Codex 「测试连接」回执：原样回 `requestId`，渲染端据此丢弃过期结果。 */
  | ({ type: "codex-test-result"; requestId: string } & CodexConnectionTestResult)
  /** Antigravity 「测试连接」回执：原样回 `requestId`，渲染端据此丢弃过期结果。 */
  | ({ type: "antigravity-test-result"; requestId: string } & AntigravityConnectionTestResult)

  | { type: "state"; snapshot: RuntimeSnapshot }
  /** 主进程设置写入后的权威回推，避免设置弹窗持有旧草稿覆盖 live settings。 */
  | { type: "settings"; settings: DesktopSettings }
  /** utility → main 的运行时上下文（激活成功后发送）：main 只持久化 lastWorkspace/currentAgentId，不转发渲染端。 */
  | { type: "runtime-context"; workspace?: string; agentId?: string; agentName?: string; sessionId?: string }
  /** 渲染端点开一个冷会话：utility 在同步解析 JSONL 之前先发这一帧，让它立刻显示
   *  「正在打开…」而不是几百毫秒毫无反馈（大会话实测 open 需要 200–300ms）。 */
  | { type: "session.opening"; path: string; sessionId?: string }
  /** 运行时已完成按 sessionId 聚焦会话（如点击桌面通知跳转），告知渲染端收起遮罩并同步分屏焦点。 */
  | { type: "session.focused"; sessionId: string; path?: string; workspace?: string }
  /** 仅对带 requestId 的 session.new 回应；sessionId 是实际创建成功的会话。 */
  | { type: "session.new-result"; requestId: string; ok: true; sessionId: string }
  | { type: "session.new-result"; requestId: string; ok: false; error: string }
  /** 响应 session.fork：带回新建分支的会话 id、路径、工作区、助手与溯源信息。 */
  | { type: "session.fork-result"; requestId: string; ok: true; sessionId: string; path: string; workspace: string; agentId: string; fork: SessionForkInfo }
  | { type: "session.fork-result"; requestId: string; ok: false; error: string }
  /** 仅回带 requestId 的队列提交；成功代表已接收/排队，不代表模型回合成功。 */
  | { type: "session.queue-result"; requestId: string; sessionId?: string; ok: true }
  | { type: "session.queue-result"; requestId: string; sessionId?: string; ok: false; error: string }
  /** 高频流式帧的增量补丁：只带变化的字段/消息/执行；首次与本会话切换仍走完整 state。 */
  | RuntimeStatePatch
  /** 切回旧会话（A→B→A 的第二跳）的定向增量帧：底座是目标会话自己的基线，只认 baseRevision。 */
  | RuntimeResumePatch
  /**
   * 响应 `state.recover` 的定向全量帧：带新分配的全局 revision。请求方用它重置目标
   * 会话的 active 基线；`requestId` 由请求方生成，过期响应（已经切走/换了请求）必须丢弃。
   */
  | { type: "state.recovery"; requestId: string; sessionId: string; snapshot: RuntimeSnapshot }
  /** 分屏格子（watched 非激活会话）的会话级快照；与 state 的节流节奏一致（50ms 批量、生命周期立即）。 */
  | { type: "session.state"; snapshot: SessionPaneSnapshot }
  /** 分屏格子的增量补丁（语义同 state.patch）。 */
  | SessionStatePatch
  /**
   * 面板作品的数据源：所有 live 会话的执行状态投影（500ms 合帧，生命周期转换立即）。
   * 与 state/session.state 的区别：不带消息正文与工具输出，目的是给面板窗口一个
   * 「谁在跑、跑什么、todo 到哪」的小载荷；main 缓存后由面板轮询 HTTP 端点取走。
   */
  | { type: "sessions.live"; sessions: PanelSessionLive[] }
  | { type: "resources"; resources: ResourceCatalog }
  /** Skill 详情读取回执（响应 skill.inspect；失败也走这条，error 内联）。 */
  | { type: "skill-detail"; detail: SkillDetail }
  /** Skill 附件预览回执（响应 skill.inspect-file；失败/二进制也走这条）。 */
  | { type: "skill-file-preview"; preview: SkillFilePreview }
  /** Skill 调用统计结果（响应 skill.usage.request / backfill / clear）。 */
  | { type: "skill-usage-result"; stats: SkillUsageStats }
  /** Skill 商店结果（响应 skill-store.* 命令；requestId 与请求原样带回，见 shared/skill-store.ts）。 */
  | { type: "skill-store-result"; result: SkillStoreResult }
  /** 停止受理回执（按成员或按任务）：delivered = 受理进入 stopping，其余为明确拒绝原因。 */
  | { type: "team.stop-result"; result: TeamStopResult; sessionId?: string }
  | { type: "todos"; todos: Todo[] }
  /** 全局快捷键呼出命令面板（主进程 push）；渲染端只负责把面板打开。 */
  | { type: "palette.open" }
  /** 全局快捷键注册失败（被占用/非法加速键），以 toast 告知用户。 */
  | { type: "shortcut.error"; accelerator: string; message: string }
  /** 会话全文检索结果（当前实现一次扫完才推送；scanned/total 供 UI 展示扫描体量）。 */
  | { type: "session.search-result"; requestId: string; hits: SessionSearchHit[]; scanned: number; total: number; done: boolean; error?: string }
  /** 响应 session.inspect：会话成分快照；会话不在运行中时回 error（UI 显示重新打开提示）。 */
  | { type: "session.inspect-result"; requestId: string; sessionId?: string; inspection?: ContextInspection; error?: string }
  | { type: "memory"; memory: MemoryEntry[] }
  /** 响应 memory.indexPreview：当前会话可见记忆的冻结索引快照。 */
  | { type: "memory.index-preview"; markdown: string; characters: number; budget: number }
  /** 响应 memory.health：记忆库健康检查结果。 */
  | { type: "memory.health"; health: MemoryHealth }
  /** 响应 memory.overview：所有项目库与助手库的原子记忆、索引快照与健康检查。 */
  | { type: "memory.overview"; overview: MemoryOverview }
  /** 响应 memory.export：可读 Markdown 导出文本。 */
  | { type: "memory.export-result"; markdown: string; libraryName: string }
  /** 响应 memory.organize.*：内置自动记忆整理的运行态与最近可撤销批次列表。 */
  | { type: "memory.organize-status"; status: MemoryOrganizeStatus }
  /** IM 通道状态变化（主进程推送；bootstrap 也带一份当前快照）。 */
  | { type: "im.status"; status: ImStatus }
  /**
   * IM 通道配置的**权威快照**（主进程独占 settings.im）：保存、删除之后推送，渲染端整体替换。
   *
   * 为什么不能只靠 `im.save-result`：删除没有回执；而且设置弹窗关闭时会回滚到打开时的
   * 快照，主进程已经落盘的配置必须能单独追上（见 `settingsAfterDialogClose`）。
   * 缺省 `im` = 一条通道都不剩（总闸关闭时 settings.im 被删除）。
   */
  | { type: "im.settings"; im?: ImSettings }
  /** Personal Agent 模式配置的权威快照（主进程落盘后推渲染端，设置弹窗关闭时不回滚）。 */
  | { type: "personal.settings"; personal?: PersonalModeSettings }
  /** Personal 主线会话创建/变更内部回报（utility → main 持久化 mainSessionPath，不转发渲染端）。 */
  | { type: "personal.mainSession"; sessionPath: string; sessionId: string }
  /** Personal 总控受控新增/更新项目路由（utility → main 持久化 settings.personal.routes，不转发渲染端）。 */
  | { type: "personal.routeUpsert"; route: PersonalDispatchRoute }
  /** Personal 总控运行态广播（暂停态 / 未送达回报数 / 观察模式拟派单建议）。 */
  | { type: "personal.status"; status: PersonalRuntimeStatus }
  /** Personal 总控已学习的派单偏好快照（响应 personal.intel.get / personal.intel.reset）。 */
  | { type: "personal.intel"; workspaces: PersonalDispatchIntelWorkspace[] }
  /** Personal 总控通过三键审批习得的持久放行规则快照（响应 personal.rules.get / revoke / clear）。 */
  | { type: "personal.rules"; rules: PersonalPermissionRule[] }
  | { type: "personal.autonomy"; status: PersonalAutonomyStatus }
  /** IM 「测试连接」结果（响应 im.channel.test；requestId 原样带回）。 */
  | { type: "im.test-result"; requestId: string; ok: boolean; message: string; botName?: string; latencyMs?: number }
  /**
   * IM 保存结果（响应 im.channel.save）：**主进程落盘后的权威配置**。
   * 面板只在收到这条（且 requestId 对得上）之后才显示「已保存」——本地计时器
   * 伪造确认会让「主进程没接上/密钥没存进去」看起来像成功。
   */
  | { type: "im.save-result"; requestId: string; ok: boolean; channel?: ImChannelConfig; enabled?: boolean; error?: string }
  /** 移动端远程桥接状态、权威配置与保存回执（主进程推送）。 */
  | { type: "remote.status"; status: RemoteBridgeStatus }
  | { type: "remote.settings"; remote?: RemoteBridgeSettings }
  | { type: "remote.save-result"; requestId: string; ok: boolean; remote?: RemoteBridgeSettings; error?: string }
  /**
   * IM 会话内部事件（utility → main，由 im-gateway 消费，**不转发渲染端**）：
   * 会话就绪、回合阶段、流式增量（700ms 合并的当前 assistant 全量文本）。
   */
  | { type: "im.session.ready"; requestId: string; sessionKey: string; sessionId?: string; sessionPath?: string; created: boolean; error?: string; model?: string }
  | { type: "im.turn"; sessionId: string; phase: "start" | "queued" | "end"; status?: "ok" | "error" | "aborted"; text?: string; error?: string }
  | { type: "im.delta"; sessionId: string; text: string }
  /** 后台任务完成后的主动推送事件（utility → main，由 im-gateway 消费，不转发渲染端）。 */
  | {
    type: "im.proactive";
    sessionKey?: string;
    sessionId?: string;
    title: string;
    text: string;
    tone?: "answer" | "error" | "neutral";
    /** 可选随本次汇报回传至飞书的本地可读产物文件（最多 3 个，≤20MB）。 */
    attachments?: Array<{ path: string; name?: string }>;
  }
  /** Personal 后台任务提出带候选项的待拍板问题（utility → main，发飞书交互拍板卡，不转发渲染端）。 */
  | {
    type: "im.question";
    sessionKey?: string;
    sessionId?: string;
    taskId: string;
    runId?: string;
    taskName: string;
    agentName: string;
    workspace: string;
    question: string;
    options: string[];
  }
  /** Personal 观察模式生成拟派单建议（utility → main，发飞书批准/忽略卡，不转发渲染端）。 */
  | {
    type: "im.proposal";
    proposal: PersonalObserveProposal;
  }
  /** Webhook 网关配置与运行态权威快照（主进程推送）。 */
  | { type: "webhook.config"; config: WebhookGatewayConfig }
  | { type: "webhook.status"; status: WebhookGatewayStatus }
  | { type: "webhook.deliveries"; items: WebhookDeliveryRecord[] }
  | { type: "webhook.op-result"; requestId: string; ok: boolean; message?: string; error?: string }
  /** 运行时对已接收 Webhook 的真实投递结果回执（utility → main，回写投递历史，不直接转发渲染端）。 */
  | { type: "webhook.delivery.outcome"; deliveryIds: string[]; status: "accepted" | "filtered" | "error"; reason?: string }
  | { type: "permission"; request: PermissionRequest }
  | { type: "permission.dismiss"; id: string }
  /** 持久化桌面应用授权清单推送（响应 computer.appGrants.get / revoke / clear，以及用户点击始终允许/始终禁止后主动广播）。 */
  | { type: "computer.appGrants"; grants: ComputerAppGrant[] }
  /** 桌面控制后台窗口实时画中画预览帧与关闭信号（纯本地 UI，不进模型上下文）。 */
  | { type: "computer.preview"; kind: "frame"; frame: ComputerPreviewFrame }
  | { type: "computer.preview"; kind: "close"; sessionId: string; hwnd?: number }
  | { type: "question"; request: QuestionRequest }
  | { type: "question.dismiss"; id: string }
  | { type: "hook-notify"; title: string; body: string; /** 触发钩子的会话；主进程据此在“正在查看且窗口聚焦”时免打扰。 */
    sessionId?: string;
    /** 该会话当前是否正被渲染端展示（激活或分屏 watch）；main 端免打扰判断用。 */
    visible?: boolean }
  | { type: "hook-notice"; kind: "info" | "warn"; message: string }
  | { type: "hook-run"; name: string; scope: "project" | "group" | "global"; event: HookEventName; ok: boolean; blocked?: boolean; detail: string; durationMs: number; source: "trigger" | "test"; at: number }
  /** checkpoint 回滚完成：逐文件结果随推送展示；渲染端据此刷新工作区树。 */
  | { type: "checkpoint-result"; sessionId: string; results: CheckpointRollbackResult[]; message?: string }
  /** 用量统计结果（响应 usage.stats.request；按需拉取，不进快照）。 */
  | { type: "usage-stats-result"; stats: UsageStats }
  /** 自动化任务列表（store 变化时推送，全角色聚合）。 */
  | { type: "automation"; tasks: AutomationTask[] }
  /** 自动化任务运行状态（running=开始，ok/error/aborted/delivered=终态）；终态携带任务名（toast 文案）与运行记录 id（看结果直达）。 */
  | { type: "automation-run"; id: string; status: "ok" | "error" | "aborted" | "delivered" | "running"; taskName?: string; runId?: string; message?: string }
  /** 自动化运行历史全量推送（每次运行结束后随终态推送，渲染端全量替换）。 */
  | { type: "automation-runs"; runs: AutomationRunRecord[] }
  /** 自动化工作台全局运行策略推送。 */
  | { type: "automation-config"; config: AutomationConfig }
  /** 自动化调度器实时队列状态（活跃运行列表 + 排队等待列表）。 */
  | { type: "automation-queue"; queue: AutomationQueueState }
  /** 工作台内运行记录只读转写回执（响应 automation.run.transcript）。 */
  | { type: "automation.run.transcript-result"; key: string; messages: ChatMessage[]; live?: boolean }
  | { type: "automation.run.transcript-error"; key: string; message: string }
  /** utility 进程请求用系统默认浏览器打开一个 URL（OAuth 授权页）；main 进程 shell.openExternal。 */  | { type: "open-external"; url: string }
  /** utility 进程请求用系统文件管理器打开本地目录（如 Skill 所在目录）；main 进程 shell.openPath。 */
  | { type: "open-path"; path: string }
  /** utility 进程发起的浏览器自动化操作；main 完成后以 browser-automation.result 命令回传。 */
  | { type: "browser-automation.request"; requestId: string; sessionKey: string; request: BrowserAutomationRequest; background?: boolean; workspace?: string }
  /** utility 进程发起的 SSH 操作（工具 execute 内 await）；main 完成后以 ssh-automation.result 回传，绕过串行命令队列。 */
  | { type: "ssh-automation.request"; requestId: string; sessionKey: string; request: SshAutomationRequest }
  /** utility 进程通知某 Pi 会话已销毁（LRU 驱逐/删除会话/移除工作区；同 id 重建不发）——main 侧释放并关闭其绑定的自动化标签页。 */
  | { type: "browser-automation.session-disposed"; sessionKey: string }
  /** utility 进程通知某后台自动化任务已结束——main 侧释放其后台浏览器归属（未在前台围观的自动关闭，前台围观中的降级为普通可关闭标签）。 */
  | { type: "browser-automation.background-finished"; sessionKey: string }
  /** utility 进程请求取消某会话正在进行或挂起的浏览器操作（如 AbortSignal 触发 / session.abort）。 */
  | { type: "browser-automation.cancel-session"; sessionKey: string }
  /** utility 进程请求渲染设计导出缩略图；main 完成后以 design-snapshot.result 命令回传。 */
  | { type: "design-snapshot.request"; requestId: string; request: DesignSnapshotRequest }
  /** utility 进程请求显示/隐藏电脑控制共驾视觉覆盖层（目标窗口高亮边框 + 点击涟漪 + 状态胶囊）。 */
  | {
      type: "computer-overlay.request";
      kind: "show" | "hide";
      text?: string;
      bounds?: { x: number; y: number; width: number; height: number };
      point?: { x: number; y: number };
      mode?: "background" | "system";
    }
  /** utility 进程请求 main 拉起一条受监管的 Codex 子进程（成员级；main 负责进程树回收）。 */
  | { type: "codex.process.start"; requestId: string; handle: string; options: CodexProcessStartOptions }
  /** 向 Codex 子进程的 stdin 写一帧（JSONL 文本；单帧上限由 main 再校验）。 */
  | { type: "codex.process.write"; handle: string; data: string }
  /** 停止一条 Codex 进程（结束整棵进程树；迟到的 write/事件按 handle 丢弃）。 */
  | { type: "codex.process.stop"; handle: string; reason?: string }
  /** utility 进程请求 main 拉起一条受监管的 Antigravity 子进程（main 负责进程树回收）。 */
  | { type: "antigravity.process.start"; requestId: string; handle: string; options: AntigravityProcessStartOptions }
  /** 向 Antigravity 子进程的 stdin 写一帧（NDJSON 文本；单帧上限由 main 再校验）。 */
  | { type: "antigravity.process.write"; handle: string; data: string }
  /** 停止一条 Antigravity 进程（结束整棵进程树；迟到的 write/事件按 handle 丢弃）。 */
  | { type: "antigravity.process.stop"; handle: string; reason?: string }
  /**
   * 失败提示。`sessionId` 只在**命令级失败**（utility 的命令分发 catch，命令本身带着会话）时给出：
   * `runtime:send` 是「发了就不回」的通道（main 侧 handler 返回 void），渲染端 `await send()`
   * 对这类失败永不 reject，只能靠这条推送知道「刚才那次发送被拒了」——发起格据此收起乐观
   * 待回复并就地提示。缺省（进程级/无会话的失败）保持原样：只弹全局 toast。
   */
  | { type: "error"; message: string; sessionId?: string }
  /** 子代理完整记录（响应 subagent.transcript）；childSessionId 用于对齐请求，executions 可选附带每步工具状态/耗时/输出/patch。 */
  | { type: "subagent.transcript-result"; childSessionId: string; messages: ChatMessage[]; executions?: ToolExecution[] }
  /** 子代理完整记录读取失败（文件不存在等）；弹窗内展示，不走全局 toast。 */
  | { type: "subagent.transcript-error"; childSessionId: string; message: string }
  | { type: "log"; level: "info" | "warn"; message: string }
  // —— 日历与个人待办推送（全量替换） ——
  | { type: "calendar-todos"; todos: CalendarTodo[] }
  // —— 作品（Gallery）推送 ——
  /** 作品清单全量替换（发布/删除/更新/记录运行/启动时推送）。 */
  | { type: "gallery.apps"; apps: GalleryAppModel[] }
  /** 发布结果提示（缩略图成功/降级、以及失败原因）；渲染端 toast。 */
  | { type: "gallery.notice"; kind: "ok" | "warn"; message: string }
  /** `.catapp` 导入/依赖安装实时进度与日志尾部推送（按 requestId 对齐）。 */
  | { type: "gallery.package-progress"; progress: GalleryPackageProgress }
  /** `.catapp` 导出/导入/派生异步结果回执（按 requestId 对齐）。 */
  | {
      type: "gallery.package-result";
      result:
        | { kind: "export-preview"; requestId: string; ok: true; preview: GalleryExportPreview }
        | { kind: "export-preview"; requestId: string; ok: false; error: string }
        | { kind: "export"; requestId: string; ok: true; outcome: GalleryExportResult }
        | { kind: "export"; requestId: string; ok: false; error: string }
        | { kind: "import-inspect"; requestId: string; ok: true; inspect: GalleryImportInspectResult }
        | { kind: "import-inspect"; requestId: string; ok: false; error: string }
        | { kind: "import-commit"; requestId: string; ok: true; outcome: GalleryImportCommitResult }
        | { kind: "import-commit"; requestId: string; ok: false; error: string; setupLog?: string; cancelled?: boolean }
        | { kind: "setup-run"; requestId: string; ok: true; outcome: GallerySetupRunResult }
        | { kind: "setup-run"; requestId: string; ok: false; error: string; appId?: string; setupLog?: string; cancelled?: boolean }
        | { kind: "fork"; requestId: string; ok: true; outcome: GalleryForkResult }
        | { kind: "fork"; requestId: string; ok: false; error: string };
    }
  /** 自定义作品市场响应（配置保存/清除由主进程回推，浏览/详情/下载预检由 utility 回推）。 */
  | { type: "gallery-market-result"; result: GalleryMarketResult }
  /** 自定义主题商店响应（由主进程统一处理配置、浏览、预览详情、下载安装与上传发布后回推）。 */
  | { type: "theme-market-result"; result: ThemeMarketResult }
  /**
   * 后台服务看板的全量快照（启动 / 就绪 / 退出 / 日志 / 停止后推送，主进程侧节流）。
   *
   * 2026-11-12 起服务型作品的进程归主进程的后台进程管理器（不再占终端标签），
   * 这条推送就是作品墙「运行中的服务」看板的数据源——面板关窗停服务也是同一张表
   * 的变化（旧版那条「面板已关闭」的孤儿标签消息随之删除）。
   */
  | { type: "gallery.services"; services: GalleryServiceRecord[] }
  /** utility → main：面板 AI 推理的流式/完成事件（主进程拦截，不转发给渲染端）。 */
  | { type: "panel.ai.event"; requestId: string; event: PanelAiStreamEvent }
  /** utility → main：面板长期记忆桥接响应（主进程拦截，不转发给渲染端）。 */
  | { type: "panel.memory.result"; requestId: string; ok: true; data: unknown }
  | { type: "panel.memory.result"; requestId: string; ok: false; error: string }
  /** utility → main：AI 反向推送结构化数据到指定面板作品（主进程缓存并实时经 SSE 推送，不转发给渲染端）。 */
  | { type: "panel.push"; appId: string; channel: string; data: unknown; summary?: string; open?: boolean }
  /** main → renderer：面板作品向主会话派发文本/任务（需授权 session.send）。 */
  | { type: "panel.session.dispatch"; appId: string; title: string; workspace: string; request: PanelSessionDispatchRequest }
  /** utility → main：优雅关停完成回执（仅主进程消费，不转发渲染端）。 */
  | { type: "runtime.shutdown-ack" }
  /** main → renderer：内网更新（主程序 + 运行时扩展包）统一状态快照。 */
  | { type: "intranet-update.state"; state: IntranetUpdateState; requestId?: string; notice?: IntranetUpdateNotice };

export interface DesktopBootstrap {
  platform: string;
  version: string;
  securityWarning?: string;
  settings: DesktopSettings;
  runtime?: RuntimeSnapshot;
  catalog?: { models: ModelOption[]; providers: ProviderOption[] };
  resources?: ResourceCatalog;
  /** 主进程存活的浏览器标签页 id（渲染端重载后 React 状态丢失，靠它恢复面板标签；空/缺省 = 无可恢复）。 */
  browserTabs?: string[];
  /** 渲染端重载后仍需展示的待决提问（主进程镜像；空/缺省 = 没有挂起的面板）。 */
  questions?: QuestionRequest[];
  /** 待决权限请求镜像，供 renderer 重载后恢复。 */
  permissions?: PermissionRequest[];
  /** IM 通道当前状态（主进程网关快照；缺省 = 没有网关或未初始化）。 */
  imStatus?: ImStatus;
  /** 移动端远程桥接状态（主进程网关快照；缺省 = 未启用或未初始化）。 */
  remoteStatus?: RemoteBridgeStatus;
  /** 入站 Webhook 网关配置与运行态快照（主进程独占）。 */
  webhookConfig?: WebhookGatewayConfig;
  webhookStatus?: WebhookGatewayStatus;
  /**
   * 正在跑的后台服务（渲染端重载后看板要能立即恢复：进程在主进程里，不随页面刷新）。
   * 缺省/空 = 没有服务在跑。
   */
  galleryServices?: GalleryServiceRecord[];
  /** 内网更新与运行环境体检快照（主进程独占维护）。 */
  intranetUpdate?: IntranetUpdateState;
  /** 首次安装启动标记：仅在本次进程启动前磁盘尚无 settings.json 时为 true，老用户升级缺省。 */
  firstRun?: boolean;
}

export interface DesktopApi {
  platform?: string;
  setTitleBarOverlay?(options: { color: string; symbolColor: string; height?: number }): Promise<void>;
  bootstrap(): Promise<DesktopBootstrap>;
  chooseWorkspace(): Promise<string | undefined>;
  /** 加号「添加附件」：系统文件对话框选文件，返回导入结果（工作区外文件自动复制进目标工作区）。 */
  chooseAttachments(workspace?: string): Promise<AttachmentImportOutcome>;
  /** 拖拽 / 粘贴等已知本机路径的附件导入（与对话框同一条管线）。 */
  importAttachments(request: AttachmentImportRequest): Promise<AttachmentImportOutcome>;
  /** 渲染端 File（拖拽 / 剪贴板）取真实磁盘路径；剪贴板位图等无路径内容返回 undefined。 */
  getPathForFile(file: File): string | undefined;
  /** 人工 SFTP 上传：系统文件对话框选文件，返回绝对路径（可含工作区外）。 */
  chooseSshUploadFiles(workspace?: string): Promise<string[]>;
  /** 位图-only 剪贴板的兜底：无图片时返回 undefined（浏览器演示环境同样返回 undefined）。 */
  readClipboardImage(): Promise<{ data: string } | undefined>;
  choosePreviewFile(): Promise<WorkspaceFilePreview | undefined>;
  readWorkspaceFile(relativePath: string, workspace?: string): Promise<WorkspaceFilePreview>;
  writeWorkspaceFile(relativePath: string, content: string, workspace?: string): Promise<WorkspaceFileWriteResult>;
  listWorkspaceDirectory(workspace: string, relativePath?: string): Promise<WorkspaceDirectoryListing>;
  searchWorkspaceFiles(workspace: string, query: string): Promise<WorkspaceFileSearchResult>;
  createWorkspaceFile(workspace: string, relativePath: string): Promise<WorkspaceEntryResult>;
  createWorkspaceDirectory(workspace: string, relativePath: string): Promise<WorkspaceEntryResult>;
  deleteWorkspaceEntry(workspace: string, relativePath: string): Promise<WorkspaceEntryResult>;
  renameWorkspaceEntry(workspace: string, relativePath: string, newName: string): Promise<WorkspaceEntryResult>;
  /** 在系统文件管理器中定位工作区条目：文件选中、文件夹进入；空路径打开工作区根目录。 */
  revealInExplorer(workspace: string, relativePath?: string): Promise<void>;
  /** 按白名单 MIME 读取工作区预览文件原始字节（供 Office 轻预览在自定义协议 fetch 受限时兜底）。 */
  readWorkspaceFileBytes?(workspace: string, relativePath: string): Promise<Uint8Array>;
  /** 读取工作区单个文件的 Unified Diff（支持已修改/未跟踪新文件/最近提交，供总控原地审阅代码改动）。 */
  readWorkspaceFileDiff?(workspace: string, relativePath: string): Promise<{ patch: string } | undefined>;
  /** 用操作系统默认关联应用打开工作区文件（如 WPS / Office / 浏览器）。 */
  openWorkspaceFileDefault?(workspace: string, relativePath: string): Promise<void>;
  /** 查询操作系统为该文件扩展名注册的关联应用列表（带图标与默认标记，按扩展名缓存）。 */
  listFileApplications?(workspace: string, relativePath: string): Promise<FileApplicationInfo[]>;
  /** 使用用户指定的关联应用打开工作区文件（不修改系统默认关联）。 */
  openWorkspaceFileWithApp?(workspace: string, relativePath: string, appId: string): Promise<void>;
  /** 使用本机已安装的 LibreOffice / MS Office / WPS 将 Office 文件转为可流式读取的 PDF。 */
  convertOfficeToPdf?(workspace: string, relativePath: string): Promise<OfficePdfConvertResult>;
  /**
   * 工作区目录是否真实存在且是目录（作品「继续开发」切工作区前的预检）。
   * 作品清单跨工作区，工作区被删/改名后需要准确的「已失效」判定，而不是把
   * 其他失败（助手归档、权限）误报成工作区问题。
   */
  workspaceDirectoryExists(path: string): Promise<boolean>;
  /** 读取工作区文件的名称/相对路径/体积（文件树「添加到聊天」组装附件用）。 */
  statWorkspaceFile(workspace: string, relativePath: string): Promise<WorkspaceFileStat>;
  /** 作品「运行」：把入口本地文件映射成 loopback 静态服务地址（真实 http origin）。 */
  galleryFileUrl(filePath: string, workspace?: string): Promise<string>;
  /** 内联沙箱微件的离线 Tailwind 运行时地址（loopback 强缓存）；不可用时返回 undefined。 */
  widgetRuntimeUrl?(): Promise<string | undefined>;
  /** 作品缩略图（data URL）：存在全局 agentDir，不在工作区内，故走专用只读通道；缺失返回 undefined。 */
  galleryThumb(fileName: string): Promise<string | undefined>;
  /**
   * 服务型作品「运行」的探测：timeoutMs 缺省 0 = 只探一次（「此刻可达吗」）。
   * 等「服务就绪」由 galleryServiceStart 一次性完成。
   */
  galleryAwaitService(input: { url: string; timeoutMs?: number }): Promise<GalleryServiceProbe>;
  /**
   * 起一个后台服务（服务型作品与面板的本地服务共用）：命令由主进程 spawn，不占终端标签。
   * 同作品同命令已在跑则复用；登记了 url 且已可达则不动它（external）。
   */
  galleryServiceStart(input: GalleryServiceStartRequest): Promise<GalleryServiceStartResult>;
  /** 停掉一个后台服务（结束整棵进程树）；已结束的记录会被移出看板。 */
  galleryServiceStop(id: string): Promise<boolean>;
  /** 重启一个后台服务（先停、等退出、再用同一份登记起新的）。 */
  galleryServiceRestart(id: string): Promise<GalleryServiceStartResult>;
  /**
   * 面板型作品「运行」：把入口网页开成独立于主界面的窗口（同作品 id 复用已有窗口）。
   * 打不开时 ok=false 并附原因（入口不在工作区内 / 不是网页文件 / 页面加载失败）。
   *
   * `reload: true` = 「运行」的完整语义：已有窗口也要**重新加载当前入口**（作品墙的运行
   * 路径传 true；继续开发之后不 reload 就会让人对着旧页面以为没生效）。缺省 false 只
   * 前置窗口——panel 页面内部的 show-main / toggle 不经过这条 IPC，永远不 reload。
   * 重载保持窗口几何、置顶与固定 origin（`pidesktop-file://w-<作品>`），只换入口路径，
   * 所以 localStorage / IndexedDB 不丢。
   *
   * 面板的本地服务不走这里——它由 galleryServiceStart 起（ownerPanelId = 作品 id），
   * 面板窗口关闭（或这次运行没能开出窗口）时主进程按 owner 自动停，外部服务不受影响。
   */
  galleryOpenPanel(input: { id: string; title: string; workspace: string; filePath: string; panel?: GalleryPanelOptions; reload?: boolean; runToken?: number }): Promise<{ ok: boolean; message?: string; stale?: boolean }>;
  /** 将窗口型面板以原生 WebContentsView 停靠在右侧预览栏（共享 pidesktop-file://w-<id> 固定 origin）。 */
  galleryDockPanel(input: { id: string; title: string; workspace: string; filePath: string; reload?: boolean; runToken?: number }): Promise<{ ok: boolean; message?: string; stale?: boolean }>;
  /** 同步停靠面板占位区域几何与显隐（隐藏仅 detach，不销毁页面）。 */
  galleryDockLayout(input: { id: string; visible: boolean; bounds?: BrowserPreviewBounds }): Promise<void>;
  /** 重载停靠面板视图（不重启本地桥接服务）。 */
  galleryDockReload(id: string): Promise<void>;
  /** 关闭停靠面板视图并按归属异步停掉平台为该面板起的本地服务。 */
  galleryDockClose(id: string): Promise<boolean>;
  /** 从右侧停靠无损弹出为独立窗口（保留协议挂载与本地桥接服务）。 */
  galleryUndockPanel(input: { id: string; title: string; workspace: string; filePath: string; panel?: GalleryPanelOptions }): Promise<{ ok: boolean; message?: string; stale?: boolean }>;
  /** 读取按工作区记忆的钉选微应用映射。 */
  galleryWorkspacePinsGet(): Promise<Record<string, string[]>>;
  /** 设置或取消某个工作区上的钉选微应用，返回最新映射。 */
  galleryWorkspacePinsSet(input: { workspace: string; appId: string; pinned: boolean }): Promise<Record<string, string[]>>;
  /**
   * 面板作品的数据用量（作品墙卡片的「数据…」）。面板窗口没开着时主进程会开一个
   * 临时隐藏窗口去量（量完即关）；量不到不是错误，回 ok:false + 原因即可。
   */
  galleryDataMeasure(appId: string): Promise<GalleryDataResult>;
  /** 清空面板作品的数据（按 origin 清，只清这一个作品；它的面板开着会顺带重载）。 */
  galleryDataClear(appId: string): Promise<GalleryDataClearResult>;
  /** 在工作区内挑选作品入口文件 / 项目目录 / 封面图片（越出工作区直接拒，不写盘）。 */
  galleryPickPath(input: { workspace: string; mode: "file" | "directory" | "image" }): Promise<{ ok: true; relativePath?: string; canceled?: boolean } | { ok: false; message: string }>;
  /** 原生保存对话框：选择 `.catapp` 导出保存路径。 */
  galleryChooseExportPath?(suggestedFileName: string): Promise<{ ok: true; filePath?: string; canceled?: boolean }>;
  /** 原生打开对话框：选择本地 `.catapp` 作品包进行导入。 */
  galleryChooseImportPackage?(): Promise<{ ok: true; filePath?: string; canceled?: boolean }>;
  /** 原生目录选择对话框：将托管/内置作品派生复制到指定工作目录。 */
  galleryChooseForkDirectory?(): Promise<{ ok: true; dirPath?: string; canceled?: boolean }>;
  /**
   * 主题导入（设置 → 外观的「导入 CSS」/「导入主题目录」）：主进程弹系统选择对话框、
   * 读盘、按 CSS 里的安全相对引用把资产写进 `<agentDir>/pidesktop-themes/current/`，
   * 渲染端只拿到 CSS 文本与统计。取消返回 `{ ok:false, canceled:true }`。
   */
  themeImport(kind: "dir" | "css"): Promise<ThemeImportOutcome>;
  /**
   * 「保存主题」：把草稿槽 `current/` 的资产归到 `<themeId>/`。
   * 刻意单独一步（不等 appearance.save）：作用域已随 CSS 等值命中变成主题 id，
   * 晚归位会让这中间的主题资产 404。失败不抛错（主题列表照旧保存）。
   */
  themePromote(themeId: string): Promise<void>;
  /** 主题商店上传选择框：选取本地 `.cattheme`/`.zip` 包或主题目录（供上传发布到主题商店）。 */
  themeChooseUpload(kind: "file" | "dir"): Promise<string | undefined>;
  browserPreview(command: BrowserPreviewCommand): Promise<BrowserPreviewState>;
  browserAutomationCancel(tabId: string): Promise<void>;
  browserAutomationControl(tabId: string, action: "takeover" | "resume"): Promise<void>;
  terminal(command: TerminalCommand): Promise<void>;
  ssh(command: SshCommand): Promise<SshCommandResult>;
  send(command: RuntimeCommand): Promise<void>;
  /** 主窗口可见/聚焦状态（隐藏到托盘、最小化、恢复）；渲染端据此暂停动画与模糊。 */
  onWindowState(listener: (state: { focused: boolean; visible: boolean }) => void): () => void;
  onRuntimeMessage(listener: (message: RuntimeMessage) => void): () => void;
  onBrowserPreviewState(tabId?: string, listener?: (state: BrowserPreviewState) => void): () => void;
  onBrowserTabsChanged(listener: (event: BrowserTabsEvent) => void): () => void;
  onBrowserElementPicked(listener: (pick: BrowserElementPick) => void): () => void;
  onBrowserTextSelected(listener: (selection: BrowserTextSelection) => void): () => void;
  onTerminalData(terminalId: string, listener: (event: TerminalEventData) => void): () => void;
  onSshData(terminalId: string, listener: (event: SshEventData) => void): () => void;
  onSshReveal(listener: (event: SshRevealEvent) => void): () => void;
  /**
   * 主机/分组清单已变化（AI 侧经 ssh-automation 改动后主进程推的**失效信号**，
   * 不带数据）：SSH 面板收到后自行重新拉 hosts。面板自己的增删改已有 refresh，
   * 所以这条只服务于「面板已打开、AI 在后台导入了一批主机」的场景。
   */
  onSshHostsChanged(listener: () => void): () => void;
  onSshTriageChanged(listener: () => void): () => void;
  /**
   * 批量执行的**增量进度帧**（每台状态变化时推一次，已节流；payload 只含行摘要，
   * 不带输出正文）。状态栏用它在进行中实时刷新；面板首次挂载仍走
   * `ssh { type: "ssh.batch.list" }` 拉当前状态作为基准。
   */
  onSshBatchProgress(listener: (batch: SshBatchSummary) => void): () => void;
}
