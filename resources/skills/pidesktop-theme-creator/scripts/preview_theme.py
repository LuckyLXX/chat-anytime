#!/usr/bin/env python3
"""为 PiDesktop 主题生成本地可视化预览 HTML 与明暗/阅读流/生成态截图。

用法：
  python preview_theme.py <theme.css> [--out <dir>] [--modes dark,light] [--width 1600] [--height 960] [--html-only]

特点：
  - 零第三方依赖（仅 Python 标准库）；
  - 自动探测仓库内的 `src/renderer/src/styles.css`（仓库外运行则回落到内置轻壳样式）；
  - 自动把主题 CSS 中的相对 `url(...)` 改写成 `file:///` 路径，并解析全部 `--pi-layer-*` / `--pi-overlay-*` 声明层，
    完整模拟 PiDesktop 运行时的壁纸与装饰层合成效果；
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
<title>{theme_name} — PiDesktop Theme Preview</title>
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
</style>
</head>
<body>
<div class="desktop-shell">
{bg_layers}
  <aside class="sidebar" data-pane="sidebar" style="display:flex; flex-direction:column;">
    <div style="padding: 16px 14px 10px; display:flex; align-items:center; justify-content:space-between;">
      <strong style="font-size:15px; color:var(--text);">PiDesktop</strong>
      <span style="font-size:11px; padding:2px 8px; border-radius:999px; background:var(--accent-soft); color:var(--accent-text); border:1px solid var(--accent-border);">{theme_name}</span>
    </div>
    <div style="padding: 4px 12px 12px;">
      <button class="new-session-button" data-control="new-session" type="button" style="width:100%; height:36px; background:var(--accent-soft); color:var(--accent-text); font-weight:600;">+ 新建对话</button>
    </div>
    <div class="session-list" style="padding: 4px 10px; display:flex; flex-direction:column; gap:5px; flex:1;">
      <div data-row-kind="workspace" data-row-expanded style="padding:6px 8px; font-size:11px; font-weight:600; color:var(--text-muted);">PiDesktop</div>
      <button class="mock-session-item" data-row-kind="session" data-row-active type="button">主题视觉验收 · 样本对话</button>
      <button class="mock-session-item" data-row-kind="session" type="button">渲染管线与流式分块优化</button>
      <button class="mock-session-item" data-row-kind="session" type="button" style="color:var(--text-muted);">自动化任务与定时巡检</button>
    </div>
    <div class="sidebar-footer" style="padding:10px 12px; border-top:1px solid var(--border); display:flex; gap:8px;">
      <button data-control="settings" type="button" style="flex:1; height:32px; border:1px solid var(--border); border-radius:8px; background:transparent; color:var(--text-muted); font-size:12px;">外观与设置</button>
    </div>
  </aside>

  <div class="workspace-main" data-pane="workspace">
    <header class="topbar" data-pane="topbar" style="display:flex; align-items:center; justify-content:space-between; padding:0 22px; height:48px;">
      <div style="display:flex; align-items:center; gap:10px;">
        <span style="font-size:14px; font-weight:650; color:var(--text);">{theme_name}</span>
        <span id="mode-badge" style="font-size:11px; color:var(--text-muted);">dark</span>
      </div>
      <div style="display:flex; gap:8px; align-items:center;">
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--success-soft); color:var(--success); border:1px solid var(--success-border);">正常</span>
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--warning-soft); color:var(--warning);">提示</span>
        <span style="font-size:11px; padding:3px 10px; border-radius:999px; background:var(--danger-soft); color:var(--danger-text); border:1px solid var(--danger-border);">告警</span>
      </div>
    </header>

    <div class="work-area" data-pane="work-area">
      <section class="conversation-pane" data-pane="conversation" data-pane-active style="--composer-space: 132px;">
        <div class="timeline" data-pane="timeline" style="padding: 26px 44px 150px; display:flex; flex-direction:column; gap:18px; max-width:780px;">
          <article class="message message-user" data-role="user" style="display:flex; justify-content:flex-end;">
            <div class="message-body message-bubble" data-part="bubble">检查一下正文、气泡、引用、代码和浮层的整体配色与层次感。</div>
          </article>

          <article class="message message-assistant" data-role="assistant" style="display:flex; gap:12px; align-items:flex-start;">
            <span class="message-avatar pi-avatar" data-part="avatar" style="background:var(--avatar-assistant); color:var(--avatar-assistant-text); flex-shrink:0;">Pi</span>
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
    </div>
  </div>

  <div id="floating-sample" class="context-menu mock-floating-preview" data-surface="context-menu" style="display:none;">
    <button class="context-menu-item" type="button"><span class="context-menu-label">复制消息</span><span class="context-menu-hint">Ctrl+C</span></button>
    <button class="context-menu-item" type="button"><span class="context-menu-label">分屏到右侧</span></button>
    <button class="context-menu-item danger" type="button"><span class="context-menu-label">删除会话</span></button>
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
</script>
</body>
</html>
"""


def parse_mode_spec(spec: str) -> tuple[str, str]:
    key = spec.strip().lower()
    if key == "dark":
        return ("dark", "mode=dark")
    if key == "light":
        return ("light", "mode=light")
    if key == "editorial-dark":
        return ("editorial-dark", "mode=dark&style=editorial")
    if key == "editorial-light":
        return ("editorial-light", "mode=light&style=editorial")
    if key == "generating":
        return ("generating", "mode=dark&generating=1")
    if key == "floating":
        return ("floating", "mode=dark&floating=1")
    raise ValueError(f"不支持的预览档位：{spec}（可选：dark, light, editorial-dark, editorial-light, generating, floating）")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成 PiDesktop 主题预览 HTML 与无头浏览器截图。")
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
