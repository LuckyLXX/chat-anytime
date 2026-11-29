import type { CSSProperties, ReactNode } from "react";
import { agentAvatarInitial, normalizeAvatarDataUrl } from "../../../shared/avatar";

export interface AgentAvatarProps {
  /** 角色显示名（未上传自定义头像时取首字展示）。 */
  name?: string;
  /** 可选自定义头像 data URL。 */
  avatar?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  fallback?: string;
  /** 可选主题部件钩子（如消息内头像的 `avatar`）。 */
  part?: string;
}

/**
 * 统一角色头像渲染器：有自定义头像时铺满裁切展示，默认展示角色名首字。
 * 复用宿主的 `.message-avatar` / `.agent-rail-avatar` 等外观类，仅在图片态附加
 * `.has-avatar-image` 去掉内边距与底色，完美兼容内置与自定义主题。
 */
export function AgentAvatar({
  name,
  avatar,
  className,
  style,
  title,
  fallback = "助",
  part
}: AgentAvatarProps): ReactNode {
  const safeAvatar = normalizeAvatarDataUrl(avatar);
  const initial = agentAvatarInitial(name, fallback);
  const classes = [className, safeAvatar ? "has-avatar-image" : undefined].filter(Boolean).join(" ");
  return (
    <span
      className={classes || undefined}
      data-part={part}
      style={safeAvatar ? undefined : style}
      title={title ?? (name?.trim() || undefined)}
      aria-label={name?.trim() || fallback}
    >
      {safeAvatar
        ? <img src={safeAvatar} alt={name?.trim() || fallback} className="agent-avatar-img" draggable={false} />
        : initial}
    </span>
  );
}

const AVATAR_OUTPUT_SIZE = 128;

/**
 * 将用户选中的本地图片居中裁切成 128×128 正方形并压成小体积 data URL（WebP 优先，
 * 兜底 PNG/JPEG），保证单头像通常仅数 KB 且不超过协议 128 KiB 上限。
 */
export async function readAvatarFileAsDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("请选择 PNG、JPG、WebP 或 GIF 图片文件");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("图片不能超过 10 MB");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("无法解码所选图片，请换一张尝试"));
      element.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) throw new Error("图片尺寸无效");
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_OUTPUT_SIZE;
    canvas.height = AVATAR_OUTPUT_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器画布不可用，无法处理头像");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE);

    const candidates = [
      canvas.toDataURL("image/webp", 0.86),
      canvas.toDataURL("image/jpeg", 0.86),
      canvas.toDataURL("image/png")
    ];
    for (const candidate of candidates) {
      const normalized = normalizeAvatarDataUrl(candidate);
      if (normalized) return normalized;
    }
    throw new Error("压缩后头像仍超过大小上限，请换一张更简洁的图片");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
