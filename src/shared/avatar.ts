/**
 * 角色头像共享工具（主进程、utility、渲染端共用，无 Node/DOM 依赖）。
 *
 * - 自定义头像：客户端压缩至 128×128 data URL，体积上限 128 KiB；
 * - 默认头像：取角色名首个 Unicode 字符（避免代理对 / Emoji 被截半）+ 按角色 id 稳定取色。
 */

const MAX_AVATAR_DATA_URL_LENGTH = 131_072;
const AVATAR_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/u;

/** 角色头像默认色板：按角色 id 稳定取色，避免每次渲染变色。 */
const AVATAR_COLORS = ["#4f46e5", "#0d9488", "#d97706", "#e11d48", "#7c3aed", "#2563eb", "#059669", "#ea580c"] as const;

export function normalizeAvatarDataUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const compact = value.trim().replace(/\s+/gu, "");
  if (!compact || compact.length > MAX_AVATAR_DATA_URL_LENGTH) return undefined;
  return AVATAR_DATA_URL_PATTERN.test(compact) ? compact : undefined;
}

export function agentAvatarInitial(name: string | undefined, fallback = "助"): string {
  const trimmed = name?.trim() ?? "";
  if (!trimmed) return fallback;
  return Array.from(trimmed)[0] || fallback;
}

export function agentAvatarColor(agentId: string): string {
  let hash = 0;
  for (let index = 0; index < agentId.length; index += 1) {
    hash = (hash * 31 + agentId.charCodeAt(index)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}
