/**
 * 上下文自动压缩策略（应用层覆盖，透传给 Pi SDK 的 SettingsManager Proxy）。
 *
 * 设计口径：
 * - 缺省（`undefined`）：完全沿用 Pi SDK / `~/.pi/agent/settings.json`（及项目级 `.pi/settings.json`）
 *   的原生配置，对既有用户和手写 Pi 配置零侵入。
 * - 显式配置：支持关闭自动压缩、按模型上下文窗口占比触发（适配 64k–1M 不同窗口）、
 *   按固定预留空间触发，以及可选覆写压缩时保留的最近上下文 token 数。
 * - 不回写 Pi 的 `settings.json`：只在运行期通过 `runtime-settings.ts` 的读取 Proxy 生效，
 *   修改应用设置后对活跃会话立即生效，无需重建会话。
 */

export type CompactionMode = "auto" | "percent" | "tokens";

export interface CompactionSettings {
  /** 是否开启上下文自动压缩（缺省 true；关闭后仍可手动 /compact）。 */
  enabled: boolean;
  /**
   * 触发阈值模式（缺省 "auto"）：
   * - "auto"：沿用 Pi 原生配置（默认预留 16,384 tokens）；
   * - "percent"：按模型上下文窗口占比触发（例如 80 表示用到 80% 时压缩）；
   * - "tokens"：按固定预留空间 reserveTokens 触发（contextWindow - reserveTokens）。
   */
  mode?: CompactionMode;
  /** mode === "percent" 时的触发占比（40–95 的整数百分比，默认 80）。 */
  thresholdPercent?: number;
  /** mode === "tokens" 时的固定预留空间（非负整数，默认 16384）。 */
  reserveTokens?: number;
  /** 压缩时尽量保留的最近上下文 token 数（非负整数；缺省沿用 Pi 原生值 20000）。 */
  keepRecentTokens?: number;
}

/** Pi SDK `getCompactionSettings(model)` 的返回形状（不引入 SDK 依赖，保持 shared 纯净）。 */
export interface EffectiveCompactionSettings {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
}

export const COMPACTION_DEFAULT_THRESHOLD_PERCENT = 80;
export const COMPACTION_MIN_THRESHOLD_PERCENT = 40;
export const COMPACTION_MAX_THRESHOLD_PERCENT = 95;
export const COMPACTION_DEFAULT_RESERVE_TOKENS = 16384;
export const COMPACTION_DEFAULT_KEEP_RECENT_TOKENS = 20000;
const COMPACTION_MAX_TOKENS = 10_000_000;

function normalizeMode(value: unknown): CompactionMode {
  return value === "percent" || value === "tokens" ? value : "auto";
}

function normalizePercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(COMPACTION_MAX_THRESHOLD_PERCENT, Math.max(COMPACTION_MIN_THRESHOLD_PERCENT, Math.round(value)));
}

function normalizeTokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(COMPACTION_MAX_TOKENS, Math.round(value));
}

/**
 * 规范化应用层上下文压缩配置。
 *
 * 坏字段各自回落/丢弃；全为默认态（enabled=true, mode="auto", 未覆盖 keepRecentTokens）
 * 时收敛为 `undefined`，让 settings.json 保持干净且运行时直接沿用 Pi 原生配置。
 */
export function normalizeCompactionSettings(value: unknown): CompactionSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const enabled = raw.enabled !== false;
  const mode = normalizeMode(raw.mode);
  const rawPercent = normalizePercent(raw.thresholdPercent);
  const rawReserve = normalizeTokenCount(raw.reserveTokens);
  const keepRecentTokens = normalizeTokenCount(raw.keepRecentTokens);

  const thresholdPercent = mode === "percent"
    ? (rawPercent ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT)
    : rawPercent;
  const reserveTokens = mode === "tokens"
    ? (rawReserve ?? COMPACTION_DEFAULT_RESERVE_TOKENS)
    : rawReserve;

  if (enabled && mode === "auto" && keepRecentTokens === undefined) return undefined;

  return {
    enabled,
    ...(mode !== "auto" ? { mode } : {}),
    ...(mode === "percent" || (!enabled && thresholdPercent !== undefined) ? { thresholdPercent } : {}),
    ...(mode === "tokens" || (!enabled && reserveTokens !== undefined) ? { reserveTokens } : {}),
    ...(keepRecentTokens !== undefined ? { keepRecentTokens } : {})
  };
}

/**
 * 小窗口安全护栏：固定预留空间不能大于等于模型窗口，否则 `contextWindow - reserveTokens <= 0`
 * 会导致每轮都误触发压缩。保留至少 10%（且至少 1024，窗口极小时为 50%）作为可用上下文。
 */
function clampReserveForWindow(reserveTokens: number, contextWindow: number | undefined): number {
  if (!contextWindow || !Number.isFinite(contextWindow) || contextWindow <= 0) return reserveTokens;
  const minUsable = contextWindow <= 1024
    ? Math.max(1, Math.floor(contextWindow * 0.5))
    : Math.max(1024, Math.floor(contextWindow * 0.1));
  const maxSafeReserve = Math.max(0, contextWindow - minUsable);
  return Math.min(reserveTokens, maxSafeReserve);
}

/**
 * 将应用层配置与 Pi 底层配置、当前模型窗口合并为最终传给 Pi SDK 的压缩参数。
 */
export function resolveEffectiveCompactionSettings(
  base: EffectiveCompactionSettings,
  preference: CompactionSettings | undefined,
  contextWindow?: number
): EffectiveCompactionSettings {
  if (!preference) return base;
  const enabled = preference.enabled !== false;
  const keepRecentTokens = preference.keepRecentTokens ?? base.keepRecentTokens;
  const mode = normalizeMode(preference.mode);

  let reserveTokens = base.reserveTokens;
  if (mode === "percent") {
    if (contextWindow && Number.isFinite(contextWindow) && contextWindow > 0) {
      const percent = normalizePercent(preference.thresholdPercent) ?? COMPACTION_DEFAULT_THRESHOLD_PERCENT;
      reserveTokens = Math.round(contextWindow * (1 - percent / 100));
    }
  } else if (mode === "tokens") {
    const requested = normalizeTokenCount(preference.reserveTokens) ?? COMPACTION_DEFAULT_RESERVE_TOKENS;
    reserveTokens = clampReserveForWindow(requested, contextWindow);
  }

  return { enabled, reserveTokens, keepRecentTokens };
}
