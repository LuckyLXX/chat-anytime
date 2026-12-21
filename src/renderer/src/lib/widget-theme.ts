import { useEffect, useState } from "react";
import type { WidgetThemeTokens } from "./content";

export interface ThemeTokens extends WidgetThemeTokens {
  key: string;
}

export type ThemeAnchorRef = { current: HTMLElement | null };

let cachedWidgetRuntimeUrl: Promise<string | undefined> | undefined;

/** 获取主进程托管的离线 Tailwind 运行时地址（进程期强缓存，跨内联微件与右侧预览共享）。 */
export function getWidgetRuntimeUrl(): Promise<string | undefined> {
  if (cachedWidgetRuntimeUrl) return cachedWidgetRuntimeUrl;
  const loader = typeof window !== "undefined" ? window.piDesktop?.widgetRuntimeUrl : undefined;
  if (typeof loader !== "function") return Promise.resolve(undefined);
  cachedWidgetRuntimeUrl = loader().catch(() => undefined);
  return cachedWidgetRuntimeUrl;
}

export function resolveThemeSource(anchor: HTMLElement | null): HTMLElement {
  return anchor?.closest<HTMLElement>("[data-theme-effective]") ?? document.documentElement;
}

export function readThemeTokens(anchor?: HTMLElement | null): ThemeTokens {
  // SSR/non-DOM guard: react-dom/server renders RichContent without a window,
  // so getComputedStyle/matchMedia are unavailable. Return neutral defaults;
  // the client re-reads real tokens once it mounts.
  if (typeof window === "undefined" || typeof document === "undefined") {
    const fallback: WidgetThemeTokens = {
      dark: false,
      surface: "#ffffff",
      surfaceRaised: "#f7f7f8",
      surfaceMuted: "#f4f4f5",
      border: "#e4e4e7",
      borderStrong: "#d1d1d6",
      text: "#18181b",
      muted: "#63636e",
      accent: "#2563eb",
      accentSoft: "#eff6ff",
      accentText: "#1d4ed8",
      accentBorder: "#bfdbfe",
      codeSurface: "#16181d",
      codeText: "#e6e8ee",
      success: "#059669",
      successSoft: "#ecfdf5",
      successBorder: "#6ee7b7",
      successText: "#047857",
      warning: "#d97706",
      warningSoft: "#fffbeb",
      warningBorder: "#fcd34d",
      warningText: "#b45309",
      danger: "#dc2626",
      dangerSoft: "#fef2f2",
      dangerBorder: "#fca5a5",
      dangerText: "#b91c1c",
      chart1: "#2563eb",
      chart2: "#059669",
      chart3: "#d97706",
      chart4: "#e11d48",
      chart5: "#0891b2",
      chart6: "#7c3aed"
    };
    return { ...fallback, key: JSON.stringify(fallback) };
  }
  const source = resolveThemeSource(anchor ?? null);
  const computed = getComputedStyle(source);
  const value = (name: string, fallback: string): string => computed.getPropertyValue(name).trim() || fallback;
  const selected = source.dataset.theme;
  const effective = source.dataset.themeEffective;
  const dark = effective ? effective === "dark" : selected === "dark" || (selected !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const tokens: WidgetThemeTokens = {
    dark,
    surface: value("--surface", dark ? "#141418" : "#ffffff"),
    surfaceRaised: value("--surface-raised", dark ? "#1b1c22" : "#f7f7f8"),
    surfaceMuted: value("--surface-muted", dark ? "#101114" : "#f4f4f5"),
    border: value("--border", dark ? "#2c2e38" : "#e4e4e7"),
    borderStrong: value("--border-strong", dark ? "#3a3d4a" : "#d1d1d6"),
    text: value("--text", dark ? "#f4f4f6" : "#18181b"),
    muted: value("--text-muted", dark ? "#a1a1aa" : "#63636e"),
    accent: value("--accent", dark ? "#60a5fa" : "#2563eb"),
    accentSoft: value("--accent-soft", dark ? "#172554" : "#eff6ff"),
    accentText: value("--accent-text", dark ? "#93c5fd" : "#1d4ed8"),
    accentBorder: value("--accent-border", dark ? "#284577" : "#bfdbfe"),
    codeSurface: value("--code-surface", "#16181d"),
    codeText: value("--code-text", "#e6e8ee"),
    success: value("--success", dark ? "#34d399" : "#059669"),
    successSoft: value("--success-soft", dark ? "#0f2e24" : "#ecfdf5"),
    successBorder: value("--success-border", dark ? "#10b981" : "#6ee7b7"),
    successText: value("--success-text", dark ? "#6ee7b7" : "#047857"),
    warning: value("--warning", dark ? "#fbbf24" : "#d97706"),
    warningSoft: value("--warning-soft", dark ? "#36260b" : "#fffbeb"),
    warningBorder: value("--warning-border", dark ? "#d97706" : "#fcd34d"),
    warningText: value("--warning-text", dark ? "#fde68a" : "#b45309"),
    danger: value("--danger", dark ? "#fb7185" : "#dc2626"),
    dangerSoft: value("--danger-soft", dark ? "#3b1522" : "#fef2f2"),
    dangerBorder: value("--danger-border", dark ? "#e11d48" : "#fca5a5"),
    dangerText: value("--danger-text", dark ? "#fda4af" : "#b91c1c"),
    chart1: value("--chart-1", dark ? "#60a5fa" : "#2563eb"),
    chart2: value("--chart-2", dark ? "#34d399" : "#059669"),
    chart3: value("--chart-3", dark ? "#fbbf24" : "#d97706"),
    chart4: value("--chart-4", dark ? "#fb7185" : "#e11d48"),
    chart5: value("--chart-5", dark ? "#22d3ee" : "#0891b2"),
    chart6: value("--chart-6", dark ? "#a78bfa" : "#7c3aed")
  };
  return { ...tokens, key: JSON.stringify(tokens) };
}

// Shared observer for the document-level theme. Most RichContent surfaces
// (chat-area Markdown/Mermaid/Widgets) and ArtifactPreview resolve against
// documentElement, so collapsing all document-scoped subscribers onto one
// MutationObserver prevents N surfaces from installing N observers.
interface DocumentThemeState {
  observer: MutationObserver;
  media: MediaQueryList;
  update: () => void;
  subscribers: Set<(tokens: ThemeTokens) => void>;
}

let documentThemeState: DocumentThemeState | undefined;
let documentThemeTokens: ThemeTokens | undefined;

function subscribeDocumentTheme(listener: (tokens: ThemeTokens) => void): () => void {
  if (!documentThemeState) {
    const subscribers = new Set<(tokens: ThemeTokens) => void>();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => {
      const next = readThemeTokens(null);
      if (documentThemeTokens && documentThemeTokens.key === next.key) return;
      documentThemeTokens = next;
      for (const subscriber of subscribers) subscriber(next);
    };
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-effective", "data-theme-preset", "data-theme-custom", "style", "class"] });
    if (document.head) observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    media.addEventListener("change", update);
    documentThemeState = { observer, media, update, subscribers };
    documentThemeTokens = readThemeTokens(null);
  }
  documentThemeState.subscribers.add(listener);
  return () => {
    const state = documentThemeState;
    if (!state) return;
    state.subscribers.delete(listener);
    if (state.subscribers.size === 0) {
      state.observer.disconnect();
      state.media.removeEventListener("change", state.update);
      documentThemeState = undefined;
      documentThemeTokens = undefined;
    }
  };
}

export function useThemeTokens(anchorRef?: ThemeAnchorRef): ThemeTokens {
  const [tokens, setTokens] = useState<ThemeTokens>(() => (
    !anchorRef && documentThemeTokens ? documentThemeTokens : readThemeTokens(anchorRef?.current)
  ));
  useEffect(() => {
    const source = resolveThemeSource(anchorRef?.current ?? null);
    if (source === document.documentElement) {
      if (documentThemeTokens) setTokens((current) => current.key === documentThemeTokens!.key ? current : documentThemeTokens!);
      return subscribeDocumentTheme((next) => setTokens((current) => current.key === next.key ? current : next));
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => {
      const next = readThemeTokens(anchorRef?.current);
      setTokens((current) => current.key === next.key ? current : next);
    };
    update();
    const observer = new MutationObserver(update);
    const previewRoot = source.closest<HTMLElement>(".theme-preview");
    observer.observe(previewRoot ?? source, { attributes: true, childList: true, characterData: true, subtree: true });
    media.addEventListener("change", update);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", update);
    };
  }, [anchorRef]);
  return tokens;
}
