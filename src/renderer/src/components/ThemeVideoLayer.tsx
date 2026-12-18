import { useEffect, useRef, useState } from "react";

/**
 * 主题视频装饰层（`--pi-video-<name>: url("loop.webm")`）。
 *
 * 为什么不是 CSS background：Chromium 对 CSS 动画图片有 AnimatedImageMemoryReducer
 * （>100 帧或解码内存 >25MB 的动图/动 WebP 一轮后直接冻帧），sprite sheet +
 * steps() 方案则是每帧全视口重绘大位图、配合 backdrop-filter 严重卡顿。`<video>`
 * 走媒体栈硬件解码 + 合成，几乎零主线程开销，是壁纸动效唯一正确的载体。
 *
 * src 不走 CSS：`<video>` 没有能接 var() 的属性，所以在元素挂载后读它**自身的
 * 计算样式**里的 `--pi-video-<name>`（自定义属性沿 DOM 继承，明暗模式、预览作用域
 * 都由 CSS 级联决定），解析出第一个 url() 赋给 src。根节点属性变化
 * （data-theme-effective / data-ui-motion 切换）时用 MutationObserver 重读。
 *
 * 动效可降级：`data-ui-motion="off"` 或系统 prefers-reduced-motion 时不挂 src，
 * 视频整体消失，露出底下的静态 `--chat-bg-image` 壁纸——主题应始终同时提供两者。
 */

const urlPattern = /url\(\s*(['"]?)([^'")]+)\1\s*\)/iu;

interface ThemeVideoLayerProps {
  name: string;
  className?: string;
  /** 主题 CSS 文本指纹：内容变化（换素材/改声明）时强制重读。 */
  revision?: string;
}

export function ThemeVideoLayer({ name, className, revision }: ThemeVideoLayerProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [src, setSrc] = useState<string | undefined>(undefined);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = el.closest<HTMLElement>("[data-theme-custom]") ?? document.documentElement;
        const raw = getComputedStyle(target).getPropertyValue(`--pi-video-${name}`).trim();
        const motionOff = document.documentElement.dataset.uiMotion === "off"
          || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const match = motionOff ? null : urlPattern.exec(raw);
        setSrc(motionOff || !match ? undefined : match[2]!.trim());
      });
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme-effective", "data-theme-custom", "data-ui-motion", "class"]
    });
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener("change", read);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      media.removeEventListener("change", read);
    };
  }, [name, revision]);

  // 无 src 时也保留隐藏元素：MutationObserver 需要挂在真实节点上以便重读，
  // 且 display:none 的 video 不参与解码，没有后台开销。
  return (
    <video
      ref={ref}
      className={`theme-layer theme-video${className ? ` ${className}` : ""}`}
      data-theme-layer={name}
      data-layer-kind="video"
      aria-hidden="true"
      muted
      autoPlay
      loop
      playsInline
      preload="auto"
      src={src}
      style={src ? undefined : { display: "none" }}
      onError={() => setSrc(undefined)}
    />
  );
}
