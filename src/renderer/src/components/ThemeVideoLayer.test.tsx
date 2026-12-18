// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeVideoLayer, isSafeThemeVideoUrl } from "./ThemeVideoLayer";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let playSpy: ReturnType<typeof vi.spyOn>;
let pauseSpy: ReturnType<typeof vi.spyOn>;
let loadSpy: ReturnType<typeof vi.spyOn>;
let reducedMotionMatches = false;
let reducedMotionListeners: Array<() => void> = [];
let intersectionCallback: IntersectionObserverCallback | undefined;

function flushFrames(): Promise<void> {
  return act(async () => {
    await new Promise<void>((resolve) => {
      queueMicrotask(() => resolve());
    });
  });
}

describe("isSafeThemeVideoUrl", () => {
  it("仅允许合法主题资产 URL 与 https 外链", () => {
    expect(isSafeThemeVideoUrl("pidesktop-file://theme/current/loop.webm")).toBe(true);
    expect(isSafeThemeVideoUrl("pidesktop-file://theme/builtin-tuka/assets%2Fidle.mp4")).toBe(true);
    expect(isSafeThemeVideoUrl("https://cdn.example.com/theme/loop.webm?v=2#t=0")).toBe(true);
  });

  it("拒绝 file / http / data / preview 协议与非法穿越地址", () => {
    expect(isSafeThemeVideoUrl("file:///C:/Users/demo/secret.mp4")).toBe(false);
    expect(isSafeThemeVideoUrl("http://example.com/loop.webm")).toBe(false);
    expect(isSafeThemeVideoUrl("pidesktop-file://preview/ws/secret.mp4")).toBe(false);
    expect(isSafeThemeVideoUrl("pidesktop-file://theme/current/..%2Fsecret.mp4")).toBe(false);
    expect(isSafeThemeVideoUrl("data:video/webm;base64,AAAA")).toBe(false);
    expect(isSafeThemeVideoUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeThemeVideoUrl("loop.webm")).toBe(false);
    expect(isSafeThemeVideoUrl("")).toBe(false);
  });
});

describe("ThemeVideoLayer", () => {
  beforeEach(() => {
    reducedMotionMatches = false;
    reducedMotionListeners = [];
    intersectionCallback = undefined;

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(0));
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return reducedMotionMatches;
      },
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: (_event: string, listener: () => void) => {
        reducedMotionListeners.push(listener);
      },
      removeEventListener: (_event: string, listener: () => void) => {
        reducedMotionListeners = reducedMotionListeners.filter((item) => item !== listener);
      }
    }));

    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        intersectionCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [0];
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

    playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);

    document.documentElement.setAttribute("data-theme-custom", "true");
    document.documentElement.setAttribute("data-theme-effective", "dark");
    document.documentElement.removeAttribute("data-ui-motion");
    document.documentElement.removeAttribute("data-ui-window-hidden");
    document.documentElement.removeAttribute("data-ui-settings-open");
    document.documentElement.style.removeProperty("--pi-video-portrait");

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.documentElement.style.removeProperty("--pi-video-portrait");
    document.documentElement.removeAttribute("data-theme-custom");
    document.documentElement.removeAttribute("data-theme-effective");
    document.documentElement.removeAttribute("data-ui-motion");
    document.documentElement.removeAttribute("data-ui-window-hidden");
    document.documentElement.removeAttribute("data-ui-settings-open");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("解析合法主题资产 URL 并起播，拒绝不安全协议", async () => {
    document.documentElement.style.setProperty("--pi-video-portrait", 'url("pidesktop-file://theme/current/loop.webm")');
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="current\0css" />);
    });
    await flushFrames();

    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/current/loop.webm");
    expect(video.style.display).toBe("");
    expect(playSpy).toHaveBeenCalled();

    // 切换为不安全协议时立即拦截并释放媒体管线
    document.documentElement.style.setProperty("--pi-video-portrait", 'url("file:///C:/secret.mp4")');
    loadSpy.mockClear();
    pauseSpy.mockClear();
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="current\0css-evil" />);
    });
    await flushFrames();

    expect(video.getAttribute("src")).toBeNull();
    expect(video.style.display).toBe("none");
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
  });

  it("作用域迁移（保存主题）即使 CSS 文本不变，也能经 revision 刷新到新 URL", async () => {
    document.documentElement.style.setProperty("--pi-video-portrait", 'url("pidesktop-file://theme/current/loop.webm")');
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="current\0default\0same-css" />);
    });
    await flushFrames();

    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/current/loop.webm");

    document.documentElement.style.setProperty("--pi-video-portrait", 'url("pidesktop-file://theme/custom-1/loop.webm")');
    playSpy.mockClear();
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="custom-1\0default\0same-css" />);
    });
    await flushFrames();

    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");
    expect(playSpy).toHaveBeenCalled();
  });

  it("窗口隐藏、设置弹层遮挡与预览滚出视口时暂停，恢复可见后立即续播且不卸载 src", async () => {
    document.documentElement.style.setProperty("--pi-video-portrait", 'url("pidesktop-file://theme/custom-1/loop.webm")');
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="custom-1\0css" pauseWhenSettingsOpen pauseWhenOffscreen />);
    });
    await flushFrames();

    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");

    // 1) 窗口最小化/隐入托盘
    pauseSpy.mockClear();
    loadSpy.mockClear();
    await act(async () => {
      document.documentElement.setAttribute("data-ui-window-hidden", "");
    });
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");

    playSpy.mockClear();
    await act(async () => {
      document.documentElement.removeAttribute("data-ui-window-hidden");
    });
    expect(playSpy).toHaveBeenCalled();

    // 2) 打开设置弹窗遮挡主壳
    pauseSpy.mockClear();
    await act(async () => {
      document.documentElement.setAttribute("data-ui-settings-open", "");
    });
    expect(pauseSpy).toHaveBeenCalled();

    playSpy.mockClear();
    await act(async () => {
      document.documentElement.removeAttribute("data-ui-settings-open");
    });
    expect(playSpy).toHaveBeenCalled();

    // 3) 预览滚出视口
    pauseSpy.mockClear();
    await act(async () => {
      intersectionCallback?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(pauseSpy).toHaveBeenCalled();

    playSpy.mockClear();
    await act(async () => {
      intersectionCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(playSpy).toHaveBeenCalled();
  });

  it("关闭动效、解码错误与组件卸载时显式 pause + load 释放解码器", async () => {
    document.documentElement.style.setProperty("--pi-video-portrait", 'url("pidesktop-file://theme/custom-1/loop.webm")');
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="custom-1\0css" />);
    });
    await flushFrames();

    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");

    // 关动效释放
    pauseSpy.mockClear();
    loadSpy.mockClear();
    await act(async () => {
      document.documentElement.setAttribute("data-ui-motion", "off");
    });
    await flushFrames();
    expect(video.getAttribute("src")).toBeNull();
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();

    // 恢复动效重新挂载 src
    await act(async () => {
      document.documentElement.removeAttribute("data-ui-motion");
    });
    await flushFrames();
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");

    // 解码错误释放
    pauseSpy.mockClear();
    loadSpy.mockClear();
    await act(async () => {
      video.dispatchEvent(new Event("error"));
    });
    expect(video.getAttribute("src")).toBeNull();
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();

    // 重新触发加载后卸载释放
    await act(async () => {
      root.render(<ThemeVideoLayer name="portrait" revision="custom-1\0css-2" />);
    });
    await flushFrames();
    expect(video.getAttribute("src")).toBe("pidesktop-file://theme/custom-1/loop.webm");

    pauseSpy.mockClear();
    loadSpy.mockClear();
    await act(async () => {
      root.unmount();
    });
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
  });
});
