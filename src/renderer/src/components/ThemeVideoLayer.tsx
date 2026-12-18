import { useEffect, useRef, useState } from "react";
import { parseThemeAssetUrl } from "../../../shared/theme-assets";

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
 * 都由 CSS 级联决定），解析出第一个 url() 并做协议白名单校验后赋给 src。根节点属性
 * 变化（data-theme-effective / data-ui-motion / data-ui-window-hidden 等）时用
 * MutationObserver 重读或暂停。
 *
 * 动效与节能：
 * - `data-ui-motion="off"` 或系统 prefers-reduced-motion 时不挂 src，显式 pause +
 *   removeAttribute("src") + load() 释放解码器与显存，露出底下的静态壁纸；
 * - 窗口隐藏（`data-ui-window-hidden` / `document.hidden`）、设置弹层遮挡主壳或
 *   预览窗滚出视口时暂停播放，恢复可见后立即续播。
 */

const urlPattern = /url\(\s*(['"]?)([^'")]+)\1\s*\)/iu;

const SRC_OBSERVED_ATTRS = new Set([
  "data-theme-effective",
  "data-theme-custom",
  "data-ui-motion",
  "class"
]);

/**
 * 仅允许合法的主题资产协议（`pidesktop-file://theme/<scope>/<rel>`）或 `https:` 外链，
 * 拒绝 `file:`、`http:`、`data:`、`pidesktop-file://preview/...` 等越权或不安全地址。
 */
export function isSafeThemeVideoUrl(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (parseThemeAssetUrl(trimmed)) return true;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 按 HTML 媒体规范，仅移除 `src` 属性不调用 `load()` 不会卸载 Chromium 媒体管线，
 * `display: none` 也不会停播。停用或卸载时显式清空并 reload 才能释放硬件解码器与显存。
 */
function releaseVideoMedia(el: HTMLVideoElement): void {
  try {
    el.pause();
    el.removeAttribute("src");
    el.load();
  } catch {
    // 测试环境（如 happy-dom）可能未完整实现媒体方法
  }
}

interface ThemeVideoLayerProps {
  name: string;
  className?: string;
  /** 主题资产作用域 + CSS 指纹：作用域迁移（保存主题）或 CSS 变化时强制重读。 */
  revision?: string;
  /** 主壳模式：打开全屏设置弹窗（`data-ui-settings-open`）时暂停背景视频，避免与预览叠加多路解码。 */
  pauseWhenSettingsOpen?: boolean;
  /** 预览模式：使用 IntersectionObserver 在预览窗滚出视口时暂停播放。 */
  pauseWhenOffscreen?: boolean;
}

export function ThemeVideoLayer({
  name,
  className,
  revision,
  pauseWhenSettingsOpen = false,
  pauseWhenOffscreen = false
}: ThemeVideoLayerProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const loadedSrcRef = useRef<string | undefined>(undefined);
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [docPaused, setDocPaused] = useState(false);
  const [offscreen, setOffscreen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;

    const computeDocPaused = (): boolean => {
      const root = document.documentElement;
      if (document.hidden || root.hasAttribute("data-ui-window-hidden")) return true;
      if (pauseWhenSettingsOpen && root.hasAttribute("data-ui-settings-open")) return true;
      return false;
    };

    const syncDocPaused = (): void => {
      setDocPaused(computeDocPaused());
    };

    const readSrc = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const motionOff = document.documentElement.dataset.uiMotion === "off"
          || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (motionOff) {
          setSrc(undefined);
          return;
        }
        const prop = `--pi-video-${name}`;
        const target = el.closest<HTMLElement>("[data-theme-custom]") ?? document.documentElement;
        const ownRaw = getComputedStyle(el).getPropertyValue(prop).trim();
        const raw = ownRaw || getComputedStyle(target).getPropertyValue(prop).trim();
        const match = urlPattern.exec(raw);
        const candidate = match?.[2]?.trim();
        setSrc(candidate && isSafeThemeVideoUrl(candidate) ? candidate : undefined);
      });
    };

    readSrc();
    syncDocPaused();

    const attributeFilter = pauseWhenSettingsOpen
      ? ["data-theme-effective", "data-theme-custom", "data-ui-motion", "data-ui-window-hidden", "data-ui-settings-open", "class"]
      : ["data-theme-effective", "data-theme-custom", "data-ui-motion", "data-ui-window-hidden", "class"];

    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.attributeName && SRC_OBSERVED_ATTRS.has(record.attributeName))) {
        readSrc();
      }
      syncDocPaused();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter });

    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener("change", readSrc);
    document.addEventListener("visibilitychange", syncDocPaused);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      media.removeEventListener("change", readSrc);
      document.removeEventListener("visibilitychange", syncDocPaused);
    };
  }, [name, revision, pauseWhenSettingsOpen]);

  const hasSrc = Boolean(src);
  useEffect(() => {
    const el = ref.current;
    if (!pauseWhenOffscreen || !hasSrc || !el || typeof IntersectionObserver !== "function") {
      setOffscreen(false);
      return;
    }
    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setOffscreen(!entry.isIntersecting);
      },
      { threshold: 0 }
    );
    intersectionObserver.observe(el);
    return () => {
      intersectionObserver.disconnect();
    };
  }, [pauseWhenOffscreen, hasSrc]);

  const paused = docPaused || (pauseWhenOffscreen && offscreen);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!src) {
      if (loadedSrcRef.current !== undefined) {
        loadedSrcRef.current = undefined;
        releaseVideoMedia(el);
      }
      return;
    }
    loadedSrcRef.current = src;
    if (paused) {
      try {
        el.pause();
      } catch {
        // 忽略测试环境异常
      }
      return;
    }
    try {
      const result = el.play();
      if (result && typeof result.catch === "function") {
        void result.catch(() => undefined);
      }
    } catch {
      // 忽略自动播放受限或测试环境异常
    }
  }, [src, paused]);

  useEffect(() => {
    const el = ref.current;
    return () => {
      if (el && loadedSrcRef.current !== undefined) {
        loadedSrcRef.current = undefined;
        releaseVideoMedia(el);
      }
    };
  }, []);

  // 无 src 时保留隐藏节点以维持 DOM 锚点供 MutationObserver 重读，
  // 真实解码器与显存已通过 releaseVideoMedia()（pause + removeAttribute + load）释放。
  return (
    <video
      ref={ref}
      className={`theme-layer theme-video${className ? ` ${className}` : ""}`}
      data-theme-layer={name}
      data-layer-kind="video"
      aria-hidden="true"
      muted
      autoPlay={!paused}
      loop
      playsInline
      preload={pauseWhenOffscreen && paused ? "metadata" : "auto"}
      src={src}
      style={src ? undefined : { display: "none" }}
      onError={() => setSrc(undefined)}
    />
  );
}
