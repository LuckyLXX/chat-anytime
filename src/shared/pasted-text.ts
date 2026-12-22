/**
 * 长文本粘贴自动折叠策略（输入框粘贴超阈值文字 → 折叠为行内小文档附件）。
 *
 * 设计口径：
 * - 缺省（`undefined`）：默认开启，满足 `>= 500` 字或 `>= 15` 行任一条件即折叠。
 * - 用户可在「设置 → 通用 → 界面」自定义开关、字数阈值与行数阈值，满足不同输入习惯。
 * - 全默认态收敛为 `undefined`，保持 `settings.json` 干净。
 */

export interface PastedTextFoldSettings {
  /** 是否开启长文本粘贴自动折叠（缺省 true）。 */
  enabled: boolean;
  /** 字符数阈值（50–50000，默认 500）。 */
  charThreshold?: number;
  /** 行数阈值（3–500，默认 15）。 */
  lineThreshold?: number;
}

export interface EffectivePastedTextFoldSettings {
  enabled: boolean;
  charThreshold: number;
  lineThreshold: number;
}

export const PASTED_TEXT_DEFAULT_CHAR_THRESHOLD = 500;
export const PASTED_TEXT_MIN_CHAR_THRESHOLD = 50;
export const PASTED_TEXT_MAX_CHAR_THRESHOLD = 50000;

export const PASTED_TEXT_DEFAULT_LINE_THRESHOLD = 15;
export const PASTED_TEXT_MIN_LINE_THRESHOLD = 3;
export const PASTED_TEXT_MAX_LINE_THRESHOLD = 500;

/** 发送给模型时直出正文的最大字符数；超过此长度自动落盘到 `.pidesktop/attachments/` 走文件引用防上下文洪泛。 */
export const PASTED_TEXT_INLINE_MODEL_LIMIT = 12000;

function normalizeIntInRange(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizePastedTextFoldSettings(value: unknown): PastedTextFoldSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const enabled = raw.enabled !== false;
  const charThreshold = normalizeIntInRange(raw.charThreshold, PASTED_TEXT_MIN_CHAR_THRESHOLD, PASTED_TEXT_MAX_CHAR_THRESHOLD);
  const lineThreshold = normalizeIntInRange(raw.lineThreshold, PASTED_TEXT_MIN_LINE_THRESHOLD, PASTED_TEXT_MAX_LINE_THRESHOLD);

  const effectiveChars = charThreshold ?? PASTED_TEXT_DEFAULT_CHAR_THRESHOLD;
  const effectiveLines = lineThreshold ?? PASTED_TEXT_DEFAULT_LINE_THRESHOLD;
  if (enabled && effectiveChars === PASTED_TEXT_DEFAULT_CHAR_THRESHOLD && effectiveLines === PASTED_TEXT_DEFAULT_LINE_THRESHOLD) {
    return undefined;
  }

  return {
    enabled,
    ...(charThreshold !== undefined && charThreshold !== PASTED_TEXT_DEFAULT_CHAR_THRESHOLD ? { charThreshold } : {}),
    ...(lineThreshold !== undefined && lineThreshold !== PASTED_TEXT_DEFAULT_LINE_THRESHOLD ? { lineThreshold } : {})
  };
}

export function resolveEffectivePastedTextFoldSettings(preference: PastedTextFoldSettings | undefined): EffectivePastedTextFoldSettings {
  if (!preference) {
    return {
      enabled: true,
      charThreshold: PASTED_TEXT_DEFAULT_CHAR_THRESHOLD,
      lineThreshold: PASTED_TEXT_DEFAULT_LINE_THRESHOLD
    };
  }
  return {
    enabled: preference.enabled !== false,
    charThreshold: normalizeIntInRange(preference.charThreshold, PASTED_TEXT_MIN_CHAR_THRESHOLD, PASTED_TEXT_MAX_CHAR_THRESHOLD) ?? PASTED_TEXT_DEFAULT_CHAR_THRESHOLD,
    lineThreshold: normalizeIntInRange(preference.lineThreshold, PASTED_TEXT_MIN_LINE_THRESHOLD, PASTED_TEXT_MAX_LINE_THRESHOLD) ?? PASTED_TEXT_DEFAULT_LINE_THRESHOLD
  };
}

export function countTextLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n?/gu, "\n").split("\n").length;
}

export function shouldFoldPastedText(text: string, preference: PastedTextFoldSettings | undefined): boolean {
  const effective = resolveEffectivePastedTextFoldSettings(preference);
  if (!effective.enabled) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return trimmed.length >= effective.charThreshold || countTextLines(text) >= effective.lineThreshold;
}

export function derivePastedTextTitle(text: string, fallbackIndex = 1): string {
  const firstLine = text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";
  const cleaned = firstLine
    .replace(/^[#【\[\-\*>\s]+/u, "")
    .replace(/[】\]]+$/u, "")
    .replace(/[「」]/gu, "")
    .trim();
  if (!cleaned) return `粘贴文本 ${fallbackIndex}`;
  return cleaned.length > 16 ? `${cleaned.slice(0, 16)}…` : cleaned;
}

export function formatPastedTextBadge(text: string): string {
  return `${text.length}字`;
}
