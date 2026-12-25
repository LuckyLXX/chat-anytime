import { useId } from "react";

/**
 * ChatAnyTime 品牌字标：蓝绿渐变圆角方块 + 白色几何 CA 笔画。
 * 默认颜色自包含；同时暴露 `data-part="brand-mark"` 与可选主题槽位
 * `--brand-mark-image` / `--brand-mark-svg-opacity`，允许主题以纯 CSS
 * 替换为专属品牌徽标（未设置时 `content: none` 零开销、像素级保持原样）。
 */
export function BrandMark({ size = 20, radius = 14.4, title = "ChatAnyTime" }: { size?: number; radius?: number; title?: string }) {
  const gradientId = useId();
  return (
    <span
      className="brand-mark-host"
      data-part="brand-mark"
      style={{ width: size, height: size, borderRadius: `${(radius / 64) * 100}%` }}
    >
      <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={title}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2F80F7" />
            <stop offset="1" stopColor="#2BD48F" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="64" height="64" rx={radius} fill={`url(#${gradientId})`} />
        <g fill="none" stroke="#ffffff" strokeWidth="46" strokeLinecap="round" strokeLinejoin="round" transform="scale(0.125)">
          <path d="M234.5 178.2 A95 95 0 1 0 234.5 333.8" />
          <path d="M285 354 L355 158 L425 354" />
          <path d="M302 298 L408 298" />
        </g>
      </svg>
    </span>
  );
}
