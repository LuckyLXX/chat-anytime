#!/usr/bin/env python3
"""为 CA 主题生成本地可视化预览 HTML 与明暗/阅读流/生成态截图。

用法：
  python preview_theme.py <theme.css> [--out <dir>] [--modes dark,light] [--width 1600] [--height 960] [--html-only]

特点：
  - 零第三方依赖（仅 Python 标准库）；
  - 自动探测仓库内的 `src/renderer/src/styles.css`（仓库外运行则回落到内置轻壳样式）；
  - 自动把主题 CSS 中的相对 `url(...)` 改写成 `file:///` 路径，并解析全部 `--pi-layer-*` / `--pi-overlay-*` 声明层，
    完整模拟 CA 运行时的壁纸与装饰层合成效果；
  - 自动查找本机 Edge / Chrome / Chromium 进行无头截图，便于创作期「睁眼验收」。
"""

from __future__ import annotations

import argparse
import html
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote


URL_RE = re.compile(r"url\(\s*(['\"]?)([^'\")]+)\1\s*\)", re.IGNORECASE)
LAYER_DECL_RE = re.compile(r"--pi-(layer|overlay)-([a-z0-9][a-z0-9-]*)(?![\w-])\s*:", re.IGNORECASE)
COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
THEME_NAME_RE = re.compile(r"Theme\s+Name\s*:\s*([^\n*]+)", re.IGNORECASE)


def to_file_uri(path: Path) -> str:
    resolved = path.resolve()
    posix = resolved.as_posix()
    if not posix.startswith("/"):
        posix = "/" + posix
    return "file://" + quote(posix, safe="/:")


def rewrite_relative_urls(css: str, css_dir: Path) -> str:
    def replace(match: re.Match[str]) -> str:
        quote_char = match.group(1) or '"'
        ref = match.group(2).strip()
        if not ref or ref.lower() == "none" or re.match(r"(?:data:|https?:|file:|blob:|#|var\()", ref, re.IGNORECASE):
            return match.group(0)
        candidate = (css_dir / ref).resolve()
        if candidate.is_file():
            return f"url({quote_char}{to_file_uri(candidate)}{quote_char})"
        return match.group(0)

    return URL_RE.sub(replace, css)


def collect_layers(css: str) -> list[tuple[str, str]]:
    stripped = COMMENT_RE.sub("", css)
    seen: dict[tuple[str, str], None] = {}
    for match in LAYER_DECL_RE.finditer(stripped):
        kind = match.group(1).lower()
        name = match.group(2).lower()
        seen[(kind, name)] = None

    def natural_key(item: tuple[str, str]) -> tuple[int, list[tuple[int, int | str]]]:
        kind, name = item
        parts = [(0, int(tok)) if tok.isdigit() else (1, tok) for tok in re.split(r"(\d+)", name)]
        return (0 if kind == "layer" else 1, parts)

    return sorted(seen.keys(), key=natural_key)


def find_app_styles(start_path: Path) -> Path | None:
    for parent in [start_path.resolve(), *start_path.resolve().parents]:
        candidate = parent / "src" / "renderer" / "src" / "styles.css"
        if candidate.is_file():
            return candidate
    script_root = Path(__file__).resolve()
    for parent in script_root.parents:
        candidate = parent / "src" / "renderer" / "src" / "styles.css"
        if candidate.is_file():
            return candidate
    return None


def find_browser(explicit: str | None) -> str | None:
    if explicit and Path(explicit).is_file():
        return explicit
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ]
    for path in candidates:
        if Path(path).is_file():
            return path
    for binary in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge", "msedge"):
        found = shutil.which(binary)
        if found:
            return found
    return None


def has_wallpaper(css: str) -> bool:
    stripped = COMMENT_RE.sub("", css)
    for match in re.finditer(r"--chat-bg-image\s*:\s*([^;]+);", stripped, re.IGNORECASE):
        if match.group(1).strip().lower() != "none":
            return True
    return False


def build_preview_html(css_path: Path, app_styles: Path | None) -> str:
    raw_css = css_path.read_text(encoding="utf-8")
    rewritten_css = rewrite_relative_urls(raw_css, css_path.parent)
    layers = collect_layers(raw_css)
    wallpaper_flag = "true" if has_wallpaper(raw_css) else "false"
    name_match = THEME_NAME_RE.search(raw_css)
    theme_name = html.escape((name_match.group(1).strip() if name_match else css_path.parent.name))

    bg_layers = "\n".join(
        f'  <div class="theme-layer" data-theme-layer="{name}" data-layer-kind="layer" style="background: var(--pi-layer-{name}, none);"></div>'
        for kind, name in layers
        if kind == "layer"
    )
    fg_layers = "\n".join(
        f'  <div class="theme-layer" data-theme-layer="{name}" data-layer-kind="overlay" style="background: var(--pi-overlay-{name}, none);"></div>'
        for kind, name in layers
        if kind == "overlay"
    )
    app_style_link = (
        f'<link rel="stylesheet" href="{to_file_uri(app_styles)}" />'
        if app_styles is not None
        else ""
    )

    return f"""<!doctype html>
<html lang="zh-CN" data-theme-effective="dark" data-theme-wallpaper="{wallpaper_flag}" data-theme-custom="true">
<head>
<meta charset="utf-8" />
<title>{theme_name} — CA Theme Preview</title>
{app_style_link}
<style>
{rewritten_css}
</style>
<style>
  html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: "Microsoft YaHei", system-ui, sans-serif; }}
  .desktop-shell {{ height: 100vh; width: 100vw; position: relative; display: grid; grid-template-columns: var(--layout-sidebar-width, 260px) minmax(0, 1fr); }}
  html[data-ui-sidebar-collapsed] .desktop-shell {{ grid-template-columns: var(--layout-sidebar-collapsed-width, 48px) minmax(0, 1fr); }}
  .mock-session-item {{
    display: flex; align-items: center; width: 100%; text-align: left;
    padding: 9px 11px; border: 0; background: transparent; color: var(--text);
    font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer;
  }}
  .mock-session-item[data-row-active] {{
    background: var(--surface-sidebar-active); color: var(--text-sidebar-active); font-weight: 600;
  }}
  .mock-composer {{
    position: absolute; left: 50%; transform: translateX(-50%); bottom: 20px;
    width: min(740px, calc(100% - 72px)); padding: 12px 16px;
    display: flex; flex-direction: column; gap: 10px;
  }}
  .mock-floating-preview {{
    position: fixed; right: 24px; top: 68px; z-index: 60; width: 196px;
  }}
  .mock-preview-hidden {{ display: none !important; }}
  .mock-work-with-preview {{
    display: grid !important;
    grid-template-columns: minmax(0, 52%) 7px minmax(0, 1fr) !important;
  }}
  .mock-work-with-preview > .content-preview-panel {{
    position: relative !important; width: auto !important; transform: none !important; animation: none !important;
  }}
  .mock-work-with-drawer {{
    display: flex !important;
  }}
  .mock-work-with-drawer > .conversation-pane {{ flex: 1 1 0; }}
  .mock-terminal-sample {{
    margin-top: 12px; border: 1px solid var(--border); border-radius: var(--radius-code-block, 10px);
    overflow: hidden; font-family: var(--font-mono); font-size: 12px; line-height: 1.55;
  }}
  .mock-terminal-box {{ height: auto; padding: 10px 12px; background: var(--terminal-bg, var(--code-surface)); color: var(--terminal-fg, var(--code-text)); }}
  .mock-ansi-green {{ color: var(--terminal-ansi-green, #9ece6a); }}
  .mock-ansi-cyan {{ color: var(--terminal-ansi-cyan, #7dcfff); }}
  .mock-ansi-yellow {{ color: var(--terminal-ansi-yellow, #e0af68); }}
  .mock-ansi-red {{ color: var(--terminal-ansi-red, #f7768e); }}
  .mock-ansi-blue {{ color: var(--terminal-ansi-blue, #7aa2f7); }}
  .mock-ansi-magenta {{ color: var(--terminal-ansi-magenta, #bb9af7); }}
  .mock-terminal-cursor {{
    display: inline-block; width: 2px; height: 13px; vertical-align: -2px;
    background: var(--terminal-cursor, var(--accent));
  }}
</style>
</head>
<body>
<div class="desktop-shell">
{bg_layers}
  <aside class="sidebar" data-pane="sidebar" style="display:flex; flex-direction:column;">
    <div style="padding: 16px 14px 10px; display:flex; align-items:center; justify-content:space-between;">
      <div style="display:flex; align-items:center; gap:8px;">
        <span class="brand-mark-host" data-part="brand-mark" style="width:24px; height:24px; border-radius:22.5%;">
          <svg width="24" height="24" viewBox="0 0 64 64" role="img" aria-label="ChatAnyTime">
            <defs><linearGradient id="preview-brand-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2F80F7"/><stop offset="1" stop-color="#2BD48F"/></linearGradient></defs>
            <rect x="0" y="0" width="64" height="64" rx="14.4" fill="url(#preview-brand-grad)"/>
            <g fill="none" stroke="#ffffff" stroke-width="46" stroke-linecap="round" stroke-linejoin="round" transform="scale(0.125)"><path d="M234.5 178.2 A95 95 0 1 0 234.5 333.8"/><path d="M285 354 L355 158 L425 354"/><path d="M302 298 L408 298"/></g>
          </svg>
        </span>
        <strong style="font-size:15px; color:var(--text);">CA</strong>
      </div>
      <span style="font-size:11px; padding:2px 8px; border-radius:999px; background:var(--accent-soft); color:var(--accent-text); border:1px solid var(--accent-border);">{theme_name}</span>
    </div>
    <div style="padding: 4px 12px 6px; display:flex; flex-direction:column; gap:8px;">
      <button type="button" class="sidebar-today-entry" data-control="today-open" aria-label="今日驾驶舱">
        <svg class="sidebar-today-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
        <span class="sidebar-today-label">今日驾驶舱</span>
        <em class="sidebar-today-badge">2</em>
      </button>
      <div class="sidebar-tabs" data-part="sidebar-tabs" role="tablist" aria-label="侧栏视图">
        <button type="button" role="tab" data-control="sidebar-tab-agents" aria-selected="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/></svg>助手<span>7</span></button>
        <button type="button" role="tab" data-control="sidebar-tab-topics" aria-selected="true" class="active"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>工作区<span>8</span></button>
      </div>
      <label class="sidebar-search" data-part="sidebar-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        <input value="" readonly placeholder="搜索工作区或话题" aria-label="搜索工作区或话题" />
      </label>
    </div>
    <div class="session-list" style="padding: 4px 10px; display:flex; flex-direction:column; gap:5px; flex:1;">
      <div class="session-workspace-heading" data-row-kind="workspace" data-row-active data-row-expanded style="padding:6px 8px; font-size:11px; font-weight:600; color:var(--text-muted); display:flex; align-items:center; gap:6px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg><span>PiDesktop</span></div>
      <button class="mock-session-item" data-row-kind="session" data-row-active type="button">主题视觉验收 · 样本对话</button>
      <button class="mock-session-item" data-row-kind="session" type="button">渲染管线与流式分块优化</button>
      <button class="mock-session-item" data-row-kind="session" type="button" style="color:var(--text-muted);">自动化任务与定时巡检</button>
    </div>
    <div style="padding: 4px 12px 8px; display:flex; flex-direction:column; gap:8px;">
      <button class="new-session-button" data-control="new-session" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>新建话题</button>
      <div class="sidebar-nav-dock" data-part="sidebar-dock" role="toolbar" aria-label="快捷入口">
        <button class="sidebar-nav-dock-item" data-control="automation-open" type="button" title="任务工作台"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg></button>
        <button class="sidebar-nav-dock-item" data-control="calendar-open" type="button" title="日历与待办"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg></button>
        <button class="sidebar-nav-dock-item" data-control="memory-center-open-nav" type="button" title="记忆中心"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/></svg></button>
        <button class="sidebar-nav-dock-item" data-control="context-center-open-nav" type="button" title="上下文中心"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 17 10 5 10-5"/></svg></button>
        <button class="sidebar-nav-dock-item" data-control="ssh-open" type="button" title="SSH 远程终端"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="6" rx="2"/><rect x="2" y="14" width="20" height="6" rx="2"/></svg></button>
      </div>
    </div>
    <div class="sidebar-footer" style="padding:10px 12px; border-top:1px solid var(--border); display:flex; gap:8px;">
      <button data-control="settings" type="button" style="flex:1; height:32px; border:1px solid var(--border); border-radius:8px; background:transparent; color:var(--text-muted); font-size:12px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/></svg>外观与设置</button>
    </div>
  </aside>

  <div class="workspace-main" data-pane="workspace">
    <header class="topbar" data-pane="topbar" style="display:flex; align-items:center; justify-content:space-between; padding:0 22px; height:48px;">
      <div class="topbar-left" style="display:flex; align-items:center; gap:10px;">
        <button type="button" class="workspace-title-trigger" data-control="workspace-open" style="height:30px; padding:0 9px; display:inline-flex; align-items:center; gap:6px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg><strong style="font-size:13px;">{theme_name}</strong></button>
        <span class="git-branch-badge" data-part="git-branch"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg><span>main</span></span>
        <span id="mode-badge" style="font-size:11px; color:var(--text-muted);">dark</span>
      </div>
      <div class="runtime-controls" style="display:flex; gap:8px; align-items:center;">
        <div class="topbar-mode-switch" data-part="mode-switch" role="group" aria-label="切换工作模式">
          <button type="button" class="topbar-mode-segment active" data-control="mode-engineering" aria-pressed="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg><span>工程</span></button>
          <button type="button" class="topbar-mode-segment" data-control="mode-personal" aria-pressed="false"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/></svg><span>总控</span></button>
        </div>
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--success-soft); color:var(--success); border:1px solid var(--success-border);">正常</span>
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--warning-soft); color:var(--warning);">提示</span>
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--danger-soft); color:var(--danger-text); border:1px solid var(--danger-border);">告警</span>
      </div>
    </header>

    <div id="work-area-root" class="work-area" data-pane="work-area">
      <section class="conversation-pane" data-pane="conversation" data-pane-active style="--composer-space: 132px;">
        <div class="automation-origin-banner" data-part="session-banner" role="region" aria-label="自动化任务来源">
          <span class="automation-origin-badge">⚡</span>
          <div class="automation-origin-copy">
            <strong>记忆整理 · 每周巡检</strong>
            <span class="automation-origin-status ok">成功 · 20m</span>
          </div>
          <div class="automation-origin-actions">
            <button type="button" class="automation-origin-btn primary">工作台</button>
          </div>
        </div>
        <div class="timeline" data-pane="timeline" style="padding: 26px 44px 150px; display:flex; flex-direction:column; gap:18px; max-width:780px;">
          <article class="message message-user" data-role="user" style="display:flex; justify-content:flex-end;">
            <div class="message-body message-bubble" data-part="bubble">检查一下正文、气泡、引用、代码和浮层的整体配色与层次感。</div>
          </article>

          <article class="message message-assistant" data-role="assistant" style="display:flex; gap:12px; align-items:flex-start;">
            <span class="message-avatar pi-avatar" data-part="avatar" style="background:var(--avatar-assistant); color:var(--avatar-assistant-text); flex-shrink:0;">CA</span>
            <div class="message-body message-bubble" data-part="bubble">
              <div class="rich-content">
                <p style="margin:0 0 10px;">当前预览使用真实 <code>styles.css</code> 与目标主题样式表，覆盖 <strong>正文排版</strong>、<a href="#" style="color:var(--link);">链接态</a>、行内代码 <code style="padding:2px 6px; border-radius:5px; background:var(--inline-code-surface); color:var(--inline-code-text);">data-part="bubble"</code> 与状态徽标。</p>
                <blockquote style="margin:10px 0; padding:8px 14px;">
                  引用块与代码块用于核查明暗双模式下的背景透出、边缘呼吸感与语法高亮对比度。
                </blockquote>
                <div class="code-block" data-part="code-block" style="margin:10px 0 0;">
                  <div class="code-toolbar"><span>css</span></div>
                  <pre><code><span class="hljs-comment">/* 面板材质与分面圆角 token 校验 */</span>
<span class="hljs-title">:root</span>[<span class="hljs-keyword">data-theme-effective</span>=<span class="hljs-string">"dark"</span>] {{
  <span class="hljs-meta">--panel-blur</span>: <span class="hljs-number">14px</span>;
  <span class="hljs-meta">--accent</span>: <span class="hljs-string">#76ccff</span>;
}}</code></pre>
                </div>
              </div>
              <details class="reply-files-panel" data-part="reply-files" open>
                <summary><span><strong>交付产物</strong><em>1</em></span></summary>
                <div class="reply-files-grid" data-single="true">
                  <div class="reply-file-row reply-file-card" style="padding:8px 10px; font-size:12px;">docs/theme-guide.md</div>
                </div>
              </details>
              <div class="message-actions" data-part="actions" style="margin-top:8px;">
                <button type="button" data-control="copy" style="width:auto; font-size:11px; padding:2px 8px; white-space:nowrap;">复制</button>
                <button type="button" data-control="regenerate" style="width:auto; font-size:11px; padding:2px 8px; white-space:nowrap;">重试</button>
              </div>
            </div>
          </article>

          <article class="message message-user" data-role="user" style="display:flex; justify-content:flex-end;">
            <div class="message-body message-bubble" data-part="bubble">看起来很有质感，再看一眼输入岛与浮层效果！</div>
          </article>
        </div>

        <div class="composer mock-composer" data-pane="composer">
          <textarea rows="2" placeholder="在此输入内容，检视输入岛光标、占位字与按钮手感…" style="width:100%; border:0; outline:0; resize:none; background:transparent; color:var(--text); font:inherit; font-size:14px;"></textarea>
          <div data-composer-zone="footer" style="display:flex; align-items:center; justify-content:space-between;">
            <div style="display:flex; gap:8px; font-size:12px; color:var(--text-muted);">
              <span>预览台</span><span>·</span><span>明暗双态</span>
            </div>
            <button id="submit-btn" data-control="send" type="button" style="height:32px; padding:0 20px; font-size:13px; font-weight:600; cursor:pointer;">发送</button>
          </div>
        </div>
      </section>

      <div id="preview-divider-sample" class="preview-divider mock-preview-hidden" data-part="preview-divider" role="separator"></div>
      <aside id="preview-panel-sample" class="content-preview-panel mock-preview-hidden" data-pane="preview" data-preview-kind="markdown" aria-label="右侧预览样本">
        <div class="preview-tabs" data-preview-zone="tabs" role="tablist">
          <div class="preview-tab active" data-part="preview-tab" data-preview-kind="markdown" data-tab-active><button type="button" class="preview-tab-main" role="tab" aria-selected="true"><span>architecture.md</span></button><button type="button" class="preview-tab-close">×</button></div>
          <div class="preview-tab" data-part="preview-tab" data-preview-kind="diff"><button type="button" class="preview-tab-main" role="tab" aria-selected="false"><span>theme.diff</span><span class="preview-tab-review-badge">2</span></button><button type="button" class="preview-tab-close">×</button></div>
          <div class="preview-tab" data-part="preview-tab" data-preview-kind="terminal"><button type="button" class="preview-tab-main" role="tab" aria-selected="false"><span>终端</span></button><button type="button" class="preview-tab-close">×</button></div>
          <div class="preview-tab" data-part="preview-tab" data-preview-kind="browser"><button type="button" class="preview-tab-main" role="tab" aria-selected="false"><span>localhost:5173</span></button><button type="button" class="preview-tab-close">×</button></div>
          <div class="preview-tab-actions" data-preview-zone="actions">
            <button class="icon-button" data-control="preview-outline-toggle" type="button" aria-pressed="false" title="大纲">≡</button>
            <button class="icon-button" type="button" title="全屏">⛶</button>
            <button class="icon-button" type="button" title="关闭">×</button>
          </div>
        </div>
        <div id="preview-body-filled" class="content-preview-body" data-preview-zone="body" style="padding:14px 18px; overflow:auto;">
          <div style="font-size:15px; font-weight:700; color:var(--text); margin-bottom:8px;">右侧预览面板 · 主题检验</div>
          <p style="margin:0 0 10px; font-size:13px; line-height:1.65; color:var(--text-muted);">同时检视右侧标签页、分割条、Diff 增删色板、嵌入式终端 ANSI 配色与底部审阅批注条。</p>
          <div class="diff-view" style="border:1px solid var(--border); border-radius:8px;">
            <span class="diff-hunk">@@ -12,4 +12,5 @@ :root[data-theme-effective="dark"]</span>
            <span class="diff-remove">-  --panel-bg-preview: rgb(15 23 42 / 90%);</span>
            <span class="diff-add">+  --panel-bg-preview: rgb(12 20 34 / 92%);</span>
            <span class="diff-add">+  --panel-bg-drawer: rgb(14 23 38 / 92%);</span>
          </div>
          <div class="mock-terminal-sample">
            <div class="mock-terminal-box" data-pane="terminal">
              <div><span class="mock-ansi-green">dev@pidesktop</span>:<span class="mock-ansi-blue">~/workspace</span>$ <span class="mock-ansi-cyan">npm test</span></div>
              <div><span class="mock-ansi-green">✓</span> <span class="mock-ansi-magenta">theme-contract-sync</span> <span class="mock-ansi-yellow">245ms</span></div>
              <div><span class="mock-ansi-red">!</span> warning: sample ansi palette preview <span class="mock-terminal-cursor"></span></div>
            </div>
          </div>
        </div>
        <div id="preview-body-empty" class="preview-empty-state mock-preview-hidden" data-preview-zone="empty">
          <div class="preview-empty-card" data-part="preview-empty-card">
            <strong>预览面板</strong>
            <em>点击以下项可打开对应的预览标签</em>
            <div class="preview-empty-state-list">
              <button type="button" class="preview-empty-state-item" data-control="preview-add-browser"><span class="preview-empty-state-item-icon"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/></svg></span><span class="preview-empty-state-item-name">浏览器</span></button>
              <button type="button" class="preview-empty-state-item" data-control="preview-add-file"><span class="preview-empty-state-item-icon"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/></svg></span><span class="preview-empty-state-item-name">文件</span></button>
              <button type="button" class="preview-empty-state-item" data-control="preview-add-terminal"><span class="preview-empty-state-item-icon"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg></span><span class="preview-empty-state-item-name">终端</span></button>
              <button type="button" class="preview-empty-state-item" data-control="preview-add-ssh"><span class="preview-empty-state-item-icon"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="6" rx="2"/><rect x="2" y="14" width="20" height="6" rx="2"/></svg></span><span class="preview-empty-state-item-name">SSH</span></button>
            </div>
          </div>
        </div>
        <div id="review-tray-sample" class="review-tray" data-preview-zone="review-tray" style="padding:8px 12px; border-top:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; font-size:12px;">
          <span style="color:var(--text);">批注篮 · <strong>2 条</strong>（Diff 1 · 选区 1）</span>
          <button type="button" class="primary-button" style="height:26px; padding:0 10px; font-size:11px;">一键发送</button>
        </div>
      </aside>

      <aside id="personal-drawer-sample" class="personal-drawer mock-preview-hidden" data-pane="personal-drawer" aria-label="任务流抽屉样本">
        <header class="personal-drawer-head">
          <div class="personal-drawer-title"><strong>后台任务流</strong><span class="personal-badge warning">1 需处理</span><span class="personal-badge running">1 运行中</span></div>
        </header>
        <div class="personal-drawer-body" style="padding:10px 12px; display:flex; flex-direction:column; gap:10px; overflow:auto;">
          <div class="personal-approval-card" data-card-kind="approval" data-card-state="attention" style="padding:10px 12px; border:1px solid var(--warning-border, var(--border)); background:var(--surface);">
            <div class="personal-approval-head"><strong>前端工程师</strong><span class="personal-ws-chip">PiDesktop</span></div>
            <div class="personal-approval-sub" style="margin:6px 0; font-size:12px; color:var(--text-muted);">请求执行命令：npm run build</div>
            <div class="personal-approval-actions" style="display:flex; gap:6px;"><button type="button" class="secondary-button compact-button">允许一次</button><button type="button" class="primary-button compact-button">本次允许</button></div>
          </div>
          <div class="personal-task-card is-running is-clickable" data-card-kind="task" data-card-state="running" style="padding:10px 12px; border:1px solid var(--accent-border); background:var(--surface);">
            <div class="personal-task-head"><span class="personal-task-name">巡检主题同步契约</span><span class="personal-open-hint">运行中</span></div>
            <div class="personal-task-meta"><span>主题设计师 · PiDesktop · 18s</span></div>
          </div>
          <div class="personal-run-card status-ok is-clickable" data-card-kind="run" data-card-state="completed" style="padding:10px 12px; border:1px solid var(--border); background:var(--surface);">
            <div class="personal-task-head"><span class="personal-task-name">生成新主题视觉方案</span><span class="personal-run-duration">42s</span></div>
            <div class="personal-task-meta"><span>视觉顾问 · 已完成交付</span></div>
          </div>
        </div>
      </aside>
    </div>
  </div>

  <div id="floating-sample" class="context-menu mock-floating-preview" data-surface="context-menu" style="display:none;">
    <button class="context-menu-item" type="button"><span class="context-menu-label">复制消息</span><span class="context-menu-hint">Ctrl+C</span></button>
    <button class="context-menu-item" type="button"><span class="context-menu-label">分屏到右侧</span></button>
    <button class="context-menu-item danger" type="button"><span class="context-menu-label">删除会话</span></button>
  </div>
  <div id="palette-sample" class="command-palette-backdrop" style="display:none;">
    <div class="command-palette" data-pane="command-palette" role="dialog" aria-label="命令面板">
      <div class="command-palette-input-row"><input value="预览" readonly /></div>
      <div class="command-palette-list">
        <div class="command-palette-group-title">工作区</div>
        <button class="command-palette-item active" type="button"><span class="command-palette-item-icon">▤</span><span class="command-palette-item-title">切换右侧预览面板</span><kbd class="command-palette-item-shortcut">Ctrl+Shift+P</kbd></button>
        <button class="command-palette-item" type="button"><span class="command-palette-item-icon">⌘</span><span class="command-palette-item-title">打开嵌入式终端</span><kbd class="command-palette-item-shortcut">Ctrl+`</kbd></button>
        <button class="command-palette-item" type="button"><span class="command-palette-item-icon">✦</span><span class="command-palette-item-title">打开主题商店</span></button>
      </div>
    </div>
  </div>
{fg_layers}
</div>
<script>
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode") || "dark";
  document.documentElement.setAttribute("data-theme-effective", mode);
  document.getElementById("mode-badge").textContent = mode;
  if (params.get("style") === "editorial") {{
    document.documentElement.setAttribute("data-ui-chat-style", "editorial");
    document.getElementById("mode-badge").textContent += " · editorial";
  }}
  if (params.get("generating") === "1") {{
    document.documentElement.setAttribute("data-ui-generating", "");
    const btn = document.getElementById("submit-btn");
    btn.setAttribute("data-control", "stop");
    btn.textContent = "停止";
    document.getElementById("mode-badge").textContent += " · generating";
  }}
  if (params.get("floating") === "1") {{
    document.getElementById("floating-sample").style.display = "block";
  }}
  const previewMode = params.get("preview");
  if (previewMode === "filled" || previewMode === "empty") {{
    const kind = previewMode === "empty" ? "empty" : "markdown";
    document.documentElement.setAttribute("data-ui-preview-open", "");
    document.documentElement.setAttribute("data-ui-preview-kind", kind);
    document.documentElement.style.setProperty("--layout-preview-width", "calc((100vw - var(--layout-sidebar-width, 260px)) * 0.48 - 7px)");
    document.getElementById("work-area-root").classList.add("mock-work-with-preview");
    document.getElementById("preview-divider-sample").classList.remove("mock-preview-hidden");
    const panel = document.getElementById("preview-panel-sample");
    panel.classList.remove("mock-preview-hidden");
    panel.setAttribute("data-preview-kind", kind);
    if (previewMode === "empty") {{
      panel.querySelector('[data-preview-zone="tabs"]').classList.add("mock-preview-hidden");
      document.getElementById("preview-body-filled").classList.add("mock-preview-hidden");
      document.getElementById("review-tray-sample").classList.add("mock-preview-hidden");
      document.getElementById("preview-body-empty").classList.remove("mock-preview-hidden");
    }}
    document.getElementById("mode-badge").textContent += previewMode === "empty" ? " · preview-empty" : " · preview";
  }}
  if (params.get("drawer") === "1") {{
    document.documentElement.setAttribute("data-ui-personal-mode", "");
    document.documentElement.setAttribute("data-ui-personal-drawer-open", "");
    document.getElementById("work-area-root").classList.add("mock-work-with-drawer");
    document.getElementById("personal-drawer-sample").classList.remove("mock-preview-hidden");
    document.getElementById("mode-badge").textContent += " · drawer";
  }}
  if (params.get("palette") === "1") {{
    document.getElementById("palette-sample").style.display = "grid";
    document.getElementById("mode-badge").textContent += " · palette";
  }}
</script>
</body>
</html>
"""


def parse_mode_spec(spec: str) -> tuple[str, str]:
    key = spec.strip().lower()
    mapping = {
        "dark": "mode=dark",
        "light": "mode=light",
        "editorial-dark": "mode=dark&style=editorial",
        "editorial-light": "mode=light&style=editorial",
        "generating": "mode=dark&generating=1",
        "floating": "mode=dark&floating=1",
        "preview-dark": "mode=dark&preview=filled",
        "preview-light": "mode=light&preview=filled",
        "preview-empty-dark": "mode=dark&preview=empty",
        "preview-empty-light": "mode=light&preview=empty",
        "drawer-dark": "mode=dark&drawer=1",
        "drawer-light": "mode=light&drawer=1",
        "palette-dark": "mode=dark&palette=1",
        "palette-light": "mode=light&palette=1",
    }
    if key in mapping:
        return (key, mapping[key])
    raise ValueError(f"不支持的预览档位：{spec}（可选：{', '.join(mapping.keys())}）")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成 CA 主题预览 HTML 与无头浏览器截图。")
    parser.add_argument("theme", type=Path, help="主题 CSS 路径")
    parser.add_argument("--out", type=Path, default=None, help="输出目录（默认写入系统临时目录）")
    parser.add_argument("--modes", default="dark,light", help="逗号分隔预览档位：dark,light,editorial-dark,editorial-light,generating,floating")
    parser.add_argument("--width", type=int, default=1600, help="截图宽度（默认 1600）")
    parser.add_argument("--height", type=int, default=960, help="截图高度（默认 960）")
    parser.add_argument("--browser", default=None, help="显式指定 Edge/Chrome 可执行文件路径")
    parser.add_argument("--html-only", action="store_true", help="只输出预览 HTML，不调用无头浏览器")
    args = parser.parse_args(argv)

    if not args.theme.is_file():
        print(f"[错误] CSS 文件不存在：{args.theme}", file=sys.stderr)
        return 2

    out_dir = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix="pidesktop-theme-preview-"))
    out_dir.mkdir(parents=True, exist_ok=True)
    app_styles = find_app_styles(args.theme.parent)
    preview_html = out_dir / "preview.html"
    preview_html.write_text(build_preview_html(args.theme, app_styles), encoding="utf-8")
    print(f"[预览] HTML: {preview_html}")

    if args.html_only:
        return 0

    browser = find_browser(args.browser)
    if not browser:
        print("[提示] 未找到本机 Edge/Chrome，已保留预览 HTML，可用浏览器手动打开核对。")
        return 0

    profile_dir = out_dir / ".browser-profile"
    base_uri = to_file_uri(preview_html)
    for raw_mode in [m for m in args.modes.split(",") if m.strip()]:
        label, query = parse_mode_spec(raw_mode)
        shot = out_dir / f"preview-{label}.png"
        cmd = [
            browser,
            "--headless=new",
            f"--user-data-dir={profile_dir}",
            f"--window-size={args.width},{args.height}",
            "--hide-scrollbars",
            "--virtual-time-budget=1500",
            f"--screenshot={shot}",
            f"{base_uri}?{query}",
        ]
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
        if shot.is_file() and shot.stat().st_size > 0:
            print(f"[截图] {label}: {shot} ({shot.stat().st_size // 1024} KB)")
        else:
            print(f"[警告] {label} 截图失败（exit={result.returncode}）：{result.stderr.strip()[:240]}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
