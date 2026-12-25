#!/usr/bin/env python3
"""校验 CA 主题的覆盖度、可移植性与颜色对比度。"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Iterable
from urllib.parse import urlsplit


EXPECTED_VARIABLES = (
    "--chat-bg-image", "--chat-bg-opacity", "--chat-bg-size", "--chat-bg-repeat", "--chat-bg-position",
    "--surface", "--surface-muted", "--surface-raised", "--surface-conversation", "--surface-sidebar",
    "--surface-sidebar-tabs", "--surface-sidebar-hover", "--surface-sidebar-active", "--surface-sidebar-badge",
    "--surface-input", "--surface-footer", "--surface-detail", "--surface-button-hover", "--preview-surface",
    "--blockquote-surface", "--panel-bg", "--text", "--text-muted", "--text-sidebar-active", "--text-on-accent", "--on-accent",
    "--text-on-user-bubble", "--avatar-user-text", "--avatar-assistant-text", "--link", "--border",
    "--border-strong", "--border-message", "--border-assistant", "--blockquote-border", "--user-bubble-border",
    "--accent-border", "--accent", "--accent-hover", "--accent-soft", "--accent-text", "--focus-ring", "--selection-bg",
    "--selection-text", "--success", "--success-soft", "--success-border", "--completed-border", "--warning",
    "--warning-soft", "--danger", "--danger-soft", "--danger-border", "--danger-text", "--blue",
    "--user-bubble", "--ai-bubble", "--avatar-user", "--avatar-assistant", "--tool-bubble-bg",
    "--tool-bubble-border", "--code-surface", "--code-text", "--inline-code-surface", "--inline-code-text",
    "--syntax-keyword", "--syntax-string", "--syntax-number", "--syntax-comment", "--syntax-title",
    "--syntax-meta", "--diff-add-text", "--diff-remove-text", "--diff-hunk-text", "--diff-meta-text",
    "--user-action-border", "--user-action-surface", "--overlay", "--shadow-sm", "--shadow-md", "--shadow-lg",
    "--scrollbar-track", "--scrollbar-thumb", "--scrollbar-thumb-hover",
)

CONTRAST_PAIRS = (
    ("--text", "--surface", 4.5, "正文文本"),
    ("--text-muted", "--surface", 4.5, "次要文本"),
    ("--text-sidebar-active", "--surface-sidebar-active", 3.0, "侧栏选中项"),
    ("--text-on-accent", "--accent", 4.5, "强调色控件"),
    ("--text-on-accent", "--accent-hover", 4.5, "强调色悬停控件"),
    ("--accent-text", "--accent-soft", 4.5, "强调内容"),
    ("--accent-text", "--surface", 4.5, "强调状态图标"),
    ("--text-on-user-bubble", "--user-bubble", 4.5, "用户气泡"),
    ("--avatar-user-text", "--avatar-user", 3.0, "用户头像"),
    ("--avatar-assistant-text", "--avatar-assistant", 3.0, "助手头像"),
    ("--link", "--surface", 4.5, "链接"),
    ("--inline-code-text", "--inline-code-surface", 4.5, "行内代码"),
    ("--code-text", "--code-surface", 4.5, "代码文本"),
    ("--syntax-keyword", "--code-surface", 3.0, "关键字语法"),
    ("--syntax-string", "--code-surface", 3.0, "字符串语法"),
    ("--syntax-number", "--code-surface", 3.0, "数字语法"),
    ("--syntax-comment", "--code-surface", 3.0, "注释语法"),
    ("--syntax-title", "--code-surface", 3.0, "标题语法"),
    ("--syntax-meta", "--code-surface", 3.0, "元信息语法"),
    ("--danger-text", "--danger-soft", 4.5, "危险状态"),
    ("--diff-add-text", "--success-soft", 4.5, "Diff 新增"),
    ("--diff-remove-text", "--danger-soft", 4.5, "Diff 删除"),
    ("--diff-hunk-text", "--accent-soft", 4.5, "Diff 定位行"),
    ("--diff-meta-text", "--accent-soft", 4.5, "Diff 元信息"),
)

COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
RULE_RE = re.compile(r"([^{}]+)\{([^{}]*)\}", re.DOTALL)
DECL_RE = re.compile(r"(--[-\w]+)\s*:\s*([^;]+);")
VAR_RE = re.compile(r"var\(\s*(--[-\w]+)(?:\s*,\s*([^)]*))?\)")
HEX_RE = re.compile(r"#([\da-f]{3,8})\b", re.IGNORECASE)
URL_RE = re.compile(r"url\(\s*(['\"]?)([^'\")]+)\1\s*\)", re.IGNORECASE)
STRUCTURAL_TYPE_RE = re.compile(r"theme\s+type\s*[:=]\s*structural", re.IGNORECASE)
LAYER_NAME_RE = re.compile(r"^--pi-(?:layer|overlay|video)-([a-z0-9][a-z0-9-]*)$")
VIDEO_ASSET_EXTS = {".webm", ".mp4", ".m4v", ".ogv"}
MAX_CSS_BYTES = 512 * 1024
MAX_ASSET_FILE_BYTES = 8 * 1024 * 1024
MAX_VIDEO_FILE_BYTES = 32 * 1024 * 1024
MAX_SCOPE_ASSET_BYTES = 64 * 1024 * 1024

# Stable theme-hook contract mirrored from the PiDesktop renderer (see the
# repository's AGENTS.md theme bullet and docs/theme-guide.md).
KNOWN_PANES = frozenset({
    "sidebar", "topbar", "workspace", "work-area", "conversation", "timeline", "composer",
    "task-panel", "memory-panel", "preview", "terminal", "ssh", "ssh-files",
    "question-panel", "settings-dialog", "permission-dialog",
    "landing", "turn-minimap", "markdown-outline",
    "gallery-menu", "gallery-wall", "gallery-services",
    "automation-settings", "automation-dialog", "automation-center", "memory-center", "context-center",
    "composer-status-stack",
    "agent-settings", "general-settings",
    "model-settings",
    "resource-settings",
    "skill-store",
    "intranet-skill-store",
    "im-channel-settings",
    "appearance-settings",
    "theme-store",
    "subagent-settings",
    "hooks-settings",
    "usage-settings",
    "personal-drawer",
    "personal-worker-banner",
    "personal-settings",
    "command-palette",
    "image-lightbox",
})
KNOWN_ROLES = frozenset({"user", "assistant", "extension"})
KNOWN_CONTROLS = frozenset({
    "new-session", "today-open", "calendar-open", "sidebar-tab-agents", "sidebar-tab-topics", "mode-engineering", "mode-personal", "settings", "workspace-open", "preview-toggle", "preview-add-browser", "preview-add-file", "preview-add-terminal", "preview-add-ssh", "task-panel-toggle", "memory-toggle",
    "memory-layer-filter", "memory-center-open", "memory-center-open-nav", "memory-center-close",
    "memory-center-refresh", "memory-center-save", "memory-center-archive", "memory-center-delete",
    "context-center-open", "context-center-open-nav", "context-center-close", "context-center-refresh",
    "context-center-prompt-view", "context-center-tool-filter",
    "send", "stop", "attach", "queue-edit", "queue-send-now", "queue-remove", "access-mode", "plan-toggle",
    "model-select", "thinking-select", "thinking-expand", "context-usage", "browser-pick", "browser-download-toggle",
    "copy", "edit", "regenerate", "share", "pane-maximize", "pane-close",
    "automation-open", "automation-run", "automation-toggle", "automation-runs-tab", "automation-dispatch", "automation-center-back", "automation-sessions-toggle", "automation-stop", "preview-outline-toggle",
    "ssh-open", "ssh-host-create", "ssh-host-save", "ssh-host-delete", "ssh-host-connect", "ssh-host-test", "ssh-trust-fingerprint", "ssh-group-create", "ssh-group-save",
    "ssh-password-submit", "ssh-password-cancel",
    "ssh-files-toggle", "ssh-upload", "ssh-download", "ssh-transfer-cancel",
    "gallery-toggle", "gallery-publish", "gallery-run", "gallery-develop", "gallery-open-wall", "gallery-remove",
    "gallery-reveal", "gallery-data", "gallery-data-clear",
    "gallery-service-open", "gallery-service-log", "gallery-service-restart", "gallery-service-stop",
    "skill-store-refresh", "skill-store-scope", "skill-store-search", "skill-store-category", "skill-store-sort",
    "skill-store-top", "skill-store-page", "skill-store-open", "skill-store-install", "skill-store-confirm-install",
    "skill-store-uninstall", "skill-store-close-detail",
    "intranet-store-url", "intranet-store-save", "intranet-store-test", "intranet-store-change", "intranet-store-refresh",
    "im-channel-enable", "im-feishu-enabled", "im-feishu-appid", "im-feishu-secret", "im-feishu-allowfrom", "im-feishu-access", "im-feishu-workspace", "im-feishu-save", "im-feishu-test", "im-custom-add", "im-custom-enabled", "im-custom-save", "im-custom-delete",
    "im-feishu-agent", "im-custom-agent", "im-custom-token-generate", "im-custom-token-reveal", "im-custom-token-copy", "im-custom-allow-any",
    "computer-toggle",
    "agent-new", "agent-save", "settings-version", "jev-test", "jev-expand", "capability-switch",
    "model-provider-add",
    "model-provider-delete",
    "model-save",
    "model-refresh",
    "model-add",
    "model-thinking-levels",
    "model-thinking-panel",
    "resource-reload",
    "mcp-add",
    "mcp-save",
    "command-add",
    "command-save",
    "appearance-open-theme-store",
    "theme-store-apply",
    "appearance-import-css",
    "appearance-import-theme",
    "appearance-clear-css",
    "appearance-save-theme",
    "appearance-chat-style",
    "appearance-blur",
    "appearance-save",
    "subagent-add",
    "subagent-save",
    "subagent-browser-tools",
    "hooks-enable",
    "hooks-add",
    "hooks-save",
    "hooks-trust",
    "hooks-run-log",
    "hooks-template",
    "usage-agent-filter",
    "command-palette-open",
})
KNOWN_ROW_KINDS = frozenset({"workspace", "session", "agent"})
KNOWN_NODE_KINDS = frozenset({"thinking", "tool-call", "text"})
KNOWN_NODE_STATES = frozenset({"running", "completed", "error", "aborted"})
KNOWN_COMPOSER_ZONES = frozenset({"queue", "plan", "status-stack", "team", "attachments", "error", "input", "footer", "stats", "popup"})
KNOWN_PREVIEW_ZONES = frozenset({"tabs", "actions", "body", "empty", "browser-bar", "review-tray"})
KNOWN_PREVIEW_KINDS = frozenset({
    "empty", "markdown", "code", "artifact", "diff", "media",
    "terminal", "ssh", "browser", "panel-app", "delegation", "status",
})
KNOWN_CARD_KINDS = frozenset({"approval", "question", "proposal", "task", "run"})
KNOWN_CARD_STATES = frozenset({"running", "queued", "attention", "review", "completed", "error", "aborted"})
KNOWN_PARTS = frozenset({
    "bubble", "avatar", "actions", "timeline", "code-block", "reply-files", "session-banner",
    "preview-tab", "preview-divider", "preview-empty-card", "split-divider", "split-pane-header",
    "brand-mark", "sidebar-tabs", "sidebar-search", "sidebar-dock", "mode-switch", "git-branch",
})
KNOWN_SURFACES = frozenset({"context-menu", "toast", "popover"})

# 已退役的钩子（功能下线后旧主题 CSS 里可能还在）：不判「未知」错误，而是提示为无效选择器。
# 2026-11-23 工作流编排下线：8 个区域、58 个控件、1 个输入框分区全部退役；
# 真正未知的钩子仍然严格报错（见 check_hooks）。
RETIRED_HOOK_VALUES = {
    "pane": frozenset({
        "workflow-center", "workflow-list", "workflow-main", "workflow-canvas",
        "workflow-inspector", "workflow-runs", "workflow-run-details", "workflow-run-strip",
        "automation-panel",
        "design", "design-toolbar", "design-tools", "design-canvas", "design-layers", "design-inspector",
    }),
    "control": frozenset({
        "automation-panel-close",
        "automation-panel-manage",
        "design-toggle",
        "design-send-ai",
        "design-export",
        "design-undo",
        "design-redo",
        "design-tool-select",
        "design-tool-frame",
        "design-tool-rect",
        "design-tool-text",
        "design-layer-lock",
        "workflow-center-open",
        "workflow-center-close",
        "workflow-view-edit",
        "workflow-view-runs",
        "workflow-refresh",
        "workflow-open",
        "workflow-create",
        "workflow-create-blank",
        "workflow-copy",
        "workflow-name",
        "workflow-save",
        "workflow-delete",
        "workflow-delete-confirm",
        "workflow-delete-cancel",
        "workflow-dirty-save",
        "workflow-dirty-discard",
        "workflow-dirty-cancel",
        "workflow-run",
        "workflow-run-start",
        "workflow-run-cancel",
        "workflow-run-input",
        "workflow-run-open",
        "workflow-run-details",
        "workflow-run-dismiss",
        "workflow-run-close",
        "workflow-run-stop",
        "workflow-run-execution",
        "workflow-run-content-artifact",
        "workflow-run-content-transcript",
        "workflow-runs-refresh",
        "workflow-runs-more",
        "workflow-stop",
        "workflow-pending-locate",
        "workflow-node-add",
        "workflow-connect",
        "workflow-edge-delete",
        "workflow-node-delete",
        "workflow-layout-auto",
        "workflow-view-fit",
        "workflow-zoom-out",
        "workflow-zoom-in",
        "workflow-zoom-reset",
        "workflow-inspector-toggle",
        "workflow-node-kind",
        "workflow-node-source",
        "workflow-node-subagent",
        "workflow-node-thinking",
        "workflow-node-tools-inherit",
        "workflow-node-tool",
        "workflow-node-access",
        "workflow-node-execution",
        "workflow-node-artifact-load",
        "workflow-node-run-details",
        "workflow-rework-toggle",
        "workflow-rework-entry",
        "workflow-rework-gate",
        "workflow-rework-attempts",
        "workflow-inspector-workflow-tab",
    }),
    "composer-zone": frozenset({"workflow"}),
}

KNOWN_LAYER_KINDS = frozenset({"layer", "overlay"})
KNOWN_UI_STATES = frozenset({
    "data-ui-settings-open", "data-ui-workspace-open", "data-ui-chat-empty",
    "data-ui-generating", "data-ui-preview-open", "data-ui-preview-fullscreen",
    "data-ui-permission-pending", "data-ui-question-pending", "data-ui-attachments",
    "data-ui-split-open", "data-ui-personal-mode", "data-ui-personal-drawer-open",
    "data-ui-sidebar-collapsed",
    # 话题列表多选模式（批量归档 / 恢复 / 删除），2026-09-28 新增。
    "data-ui-session-multiselect",
})
RETIRED_UI_STATES = frozenset({"data-ui-design-open"})
# 带值（非布尔）的 <html> 状态钩子：存在性之外允许匹配具体取值。
VALUE_UI_STATES = {
    # 侧栏视图：源码取值为 topics | files | archived（archived = 已归档话题屏；
    # agents 是侧栏分页 sidebarTab，不是本属性）。
    "data-ui-sidebar-view": frozenset({"topics", "files", "archived"}),
    "data-ui-preview-kind": frozenset({
        "empty", "markdown", "code", "artifact", "diff", "media",
        "terminal", "ssh", "browser", "panel-app", "delegation", "status",
    }),
    "data-ui-density": frozenset({"compact", "comfortable", "relaxed"}),
    "data-ui-radius": frozenset({"square", "small", "medium", "round"}),
    "data-ui-chat-style": frozenset({"editorial", "bubble"}),
    "data-ui-motion": frozenset({"off"}),
    "data-ui-ai-phase": frozenset({"idle", "thinking", "tooling", "streaming", "settled-ok", "settled-error"}),
    "data-ui-bg-activity": frozenset({"idle", "running", "attention"}),
}
# 需要取值的钩子 -> 合法取值集合（与 AGENTS.md 的公开契约同步）。
# 未登记的 data-control（rail-topics / rail-search / rail-agents / sidebar-collapse /
# sidebar-expand 等）是侧栏折叠窄条上的实现细节，不在契约内，主题不要依赖。
VALUE_HOOK_ATTRS = {
    "pane": KNOWN_PANES,
    "role": KNOWN_ROLES,
    "control": KNOWN_CONTROLS,
    "part": KNOWN_PARTS,
    "surface": KNOWN_SURFACES,
    "row-kind": KNOWN_ROW_KINDS,
    "node-kind": KNOWN_NODE_KINDS,
    "node-state": KNOWN_NODE_STATES,
    "composer-zone": KNOWN_COMPOSER_ZONES,
    "preview-zone": KNOWN_PREVIEW_ZONES,
    "preview-kind": KNOWN_PREVIEW_KINDS,
    "card-kind": KNOWN_CARD_KINDS,
    "card-state": KNOWN_CARD_STATES,
    "layer-kind": KNOWN_LAYER_KINDS,
}
# 存在性（布尔）钩子：出现即真，不带值匹配。
BOOLEAN_HOOK_ATTRS = frozenset({"row-active", "row-expanded", "tab-active"})
HOOK_ATTR_RE = re.compile(
    r"\[\s*data-(pane|role|control|part|surface|row-kind|row-active|row-expanded|tab-active|node-kind|node-state|composer-zone|preview-zone|preview-kind|card-kind|card-state|layer-kind|theme-layer|ui-[a-z-]+)"
    r"(?:\s*([~^|$*]?=)\s*(?:\"([\w-]*)\"|'([\w-]*)'|([\w-]*)))?"
    r"\s*\]"
)


def strip_comments(css: str) -> str:
    return COMMENT_RE.sub("", css)


def selector_modes(selector: str) -> tuple[str, ...]:
    lowered = selector.lower()
    dark = bool(re.search(r"(?:data-theme-effective|data-theme|theme)[^{}]*[=:][\s\"']*dark|\.theme-dark|:not\(\.theme-light\)", lowered))
    light = bool(re.search(r"(?:data-theme-effective|data-theme)[^{}]*[=:][\s\"']*light|\.theme-light", lowered))
    if dark and not light:
        return ("dark",)
    if light and not dark:
        return ("light",)
    return ("light", "dark")


def parse_variables(css: str) -> dict[str, dict[str, str]]:
    variables = {"light": {}, "dark": {}}
    for match in RULE_RE.finditer(strip_comments(css)):
        selector = match.group(1).strip()
        declarations = dict(DECL_RE.findall(match.group(2)))
        if not declarations:
            continue
        modes = selector_modes(selector)
        is_generic = modes == ("light", "dark")
        for mode in modes:
            for name, value in declarations.items():
                # A generic root rule is a fallback. Mode-specific rules win
                # even when a formatter placed the generic rule later.
                if is_generic:
                    variables[mode].setdefault(name, value.strip())
                else:
                    variables[mode][name] = value.strip()
    return variables


def parse_channel(value: str) -> float | None:
    value = value.strip()
    if value.endswith("%"):
        try:
            return max(0.0, min(255.0, float(value[:-1]) * 2.55))
        except ValueError:
            return None
    try:
        return max(0.0, min(255.0, float(value)))
    except ValueError:
        return None


def parse_alpha(value: str) -> float | None:
    value = value.strip()
    if value.endswith("%"):
        try:
            return max(0.0, min(1.0, float(value[:-1]) / 100.0))
        except ValueError:
            return None
    try:
        return max(0.0, min(1.0, float(value)))
    except ValueError:
        return None


def parse_color(value: str) -> tuple[float, float, float, float] | None:
    hex_match = HEX_RE.search(value)
    if hex_match:
        digits = hex_match.group(1)
        if len(digits) in (3, 4):
            digits = "".join(char * 2 for char in digits)
        if len(digits) not in (6, 8):
            return None
        channels = tuple(int(digits[index:index + 2], 16) / 255.0 for index in range(0, 6, 2))
        alpha = int(digits[6:8], 16) / 255.0 if len(digits) == 8 else 1.0
        return (*channels, alpha)

    function = re.search(r"rgba?\(([^)]*)\)", value, re.IGNORECASE)
    if not function:
        return None
    parts = [part for part in re.split(r"\s*[,/]\s*|\s+", function.group(1).strip()) if part]
    if len(parts) < 3:
        return None
    channels = [parse_channel(part) for part in parts[:3]]
    if any(channel is None for channel in channels):
        return None
    alpha = parse_alpha(parts[3]) if len(parts) > 3 else 1.0
    if alpha is None:
        return None
    red, green, blue = (float(channel) / 255.0 for channel in channels)
    return (red, green, blue, alpha)


def resolve_value(name: str, mode: str, variables: dict[str, dict[str, str]], stack: tuple[str, ...] = ()) -> str | None:
    if name in stack:
        return None
    raw = variables[mode].get(name)
    if raw is None:
        return None

    def replace(match: re.Match[str]) -> str:
        variable = match.group(1)
        fallback = match.group(2)
        resolved = resolve_value(variable, mode, variables, (*stack, name))
        if resolved is not None:
            return resolved
        return fallback.strip() if fallback else match.group(0)

    resolved = VAR_RE.sub(replace, raw).strip()
    return resolved if resolved != raw or not VAR_RE.search(raw) else None


def composite(color: tuple[float, float, float, float], background: tuple[float, float, float, float]) -> tuple[float, float, float]:
    alpha = color[3] + background[3] * (1.0 - color[3])
    if alpha <= 0:
        return (0.0, 0.0, 0.0)
    return tuple((color[index] * color[3] + background[index] * background[3] * (1.0 - color[3])) / alpha for index in range(3))


def resolve_color(name: str, mode: str, variables: dict[str, dict[str, str]], background_name: str | None = None) -> tuple[float, float, float] | None:
    value = resolve_value(name, mode, variables)
    if value is None:
        return None
    parsed = parse_color(value)
    if parsed is None:
        return None
    if parsed[3] >= 1.0 or background_name is None:
        return parsed[:3]
    background_value = resolve_color(background_name, mode, variables)
    if background_value is None:
        return None
    return composite(parsed, (*background_value, 1.0))


def channel_luminance(channel: float) -> float:
    return channel / 12.92 if channel <= 0.03928 else ((channel + 0.055) / 1.055) ** 2.4


def contrast(first: tuple[float, float, float], second: tuple[float, float, float]) -> float:
    first_luminance = sum(weight * channel_luminance(channel) for weight, channel in zip((0.2126, 0.7152, 0.0722), first))
    second_luminance = sum(weight * channel_luminance(channel) for weight, channel in zip((0.2126, 0.7152, 0.0722), second))
    lighter, darker = max(first_luminance, second_luminance), min(first_luminance, second_luminance)
    return (lighter + 0.05) / (darker + 0.05)


def check_contrast(variables: dict[str, dict[str, str]], partial: bool = False) -> list[str]:
    errors: list[str] = []
    for mode in ("light", "dark"):
        for foreground, background, target, label in CONTRAST_PAIRS:
            if partial and not (foreground in variables[mode] and background in variables[mode]):
                # 结构主题叠加在内置 token 基底之上；只检查主题实际重定义的组合。
                continue
            foreground_color = resolve_color(foreground, mode, variables, background)
            background_color = resolve_color(background, mode, variables)
            if foreground_color is None or background_color is None:
                errors.append(f"{mode}: 无法解析 {foreground} / {background}（{label}）")
                continue
            value = contrast(foreground_color, background_color)
            if value < target:
                errors.append(f"{mode}: {foreground} 在 {background} 上为 {value:.2f}:1，需要 {target:.1f}:1（{label}）")
    return errors


def declared_layer_names(css: str) -> set[str]:
    return {
        match_object.group(1)
        for rule in RULE_RE.finditer(strip_comments(css))
        for declared, _value in DECL_RE.findall(rule.group(2))
        if (match_object := LAYER_NAME_RE.match(declared))
    }


def check_layers(css: str) -> list[str]:
    errors: list[str] = []
    for match in RULE_RE.finditer(strip_comments(css)):
        for name, value in DECL_RE.findall(match.group(2)):
            if name.startswith(("--pi-layer-", "--pi-overlay-", "--pi-video-")) and not LAYER_NAME_RE.match(name):
                errors.append(f"装饰层名必须为小写 [a-z0-9-]：{name}")
            if name.startswith("--pi-video-"):
                urls = [u.strip() for _, u in URL_RE.findall(value) if u.strip()]
                if not urls:
                    # 允许显式禁用（如亮色模式不用视频，降级到静态壁纸）。
                    if value.strip().lower() not in {"none", ""}:
                        errors.append(f"{name} 的值必须包含视频 url()（或显式 none 降级）")
                elif Path(urlsplit(urls[0]).path).suffix.lower() not in VIDEO_ASSET_EXTS:
                    errors.append(f"{name} 的首个 url() 需指向应用可解码的视频（{', '.join(sorted(VIDEO_ASSET_EXTS))}）；当前：{urls[0]}")
    return errors


def check_hooks(css: str, layer_names: set[str]) -> list[str]:
    """按契约名单校验 data-pane / data-role / data-control / data-* 行级与分区钩子、
    data-ui-* 状态钩子、data-theme-layer 装饰层引用，拼写错误无法静默失效。"""
    errors: list[str] = []
    reported: set[str] = set()
    for match in HOOK_ATTR_RE.finditer(strip_comments(css)):
        kind = match.group(1)
        matcher = match.group(2)
        value = next((group for group in match.groups()[2:] if group is not None), None)
        token = f"{kind}:{value}:{bool(matcher)}"
        if token in reported:
            continue
        reported.add(token)
        if kind in VALUE_HOOK_ATTRS:
            known = VALUE_HOOK_ATTRS[kind]
            if not matcher or not value:
                errors.append(f"[data-{kind}] 钩子必须带取值；合法取值：{', '.join(sorted(known))}")
            elif value not in known:
                if value in RETIRED_HOOK_VALUES.get(kind, ()):
                    continue  # 退役钩子只在 check_retired_hooks 里提示，不算未知
                errors.append(f"未知的 data-{kind} 取值 \"{value}\"；合法取值：{', '.join(sorted(known))}")
        elif kind in BOOLEAN_HOOK_ATTRS:
            if matcher:
                errors.append(f"[data-{kind}] 为存在性钩子，不要匹配具体值")
        elif kind.startswith("ui-"):
            attribute = f"data-{kind}"
            if attribute in VALUE_UI_STATES:
                allowed = VALUE_UI_STATES[attribute]
                if not matcher or not value:
                    errors.append(f"[{attribute}] 为带值状态钩子，必须匹配取值：{', '.join(sorted(allowed))}")
                elif value not in allowed:
                    errors.append(f"未知的 [{attribute}] 取值 \"{value}\"；合法取值：{', '.join(sorted(allowed))}")
            else:
                if attribute in RETIRED_UI_STATES:
                    continue  # 退役状态只在 check_retired_hooks 里提示，不算未知
                if attribute not in KNOWN_UI_STATES:
                    errors.append(f"未知的状态钩子 [{attribute}]；合法钩子：{', '.join(sorted(KNOWN_UI_STATES))}")
                elif matcher:
                    errors.append(f"[{attribute}] 为存在性钩子，不要匹配具体值")
        elif kind == "theme-layer":
            if not matcher or not value:
                errors.append("[data-theme-layer] 钩子必须带取值（装饰层名）")
            elif value not in layer_names:
                errors.append(f'data-theme-layer="{value}" 未声明对应的 --pi-layer-<name> / --pi-overlay-<name> / --pi-video-<name> 装饰层')
    return errors


def check_retired_hooks(css: str) -> list[str]:
    """已退役钩子的迁移提示（警告，不阻断通过）。

    功能下线后，旧主题里指向「工作流中心」一类已退役区域的选择器永远命中不了
    任何元素；把它们列出来让作者直接删，而不是判成「未知钩子」逼人改名。
    """
    warnings: list[str] = []
    reported: set[str] = set()
    for match in HOOK_ATTR_RE.finditer(strip_comments(css)):
        kind = match.group(1)
        value = next((group for group in match.groups()[2:] if group is not None), None)
        if kind.startswith("ui-"):
            attribute = f"data-{kind}"
            if attribute in RETIRED_UI_STATES and attribute not in reported:
                reported.add(attribute)
                warnings.append(
                    f'[{attribute}] 是已退役的状态钩子（对应功能已下线），选择器不再命中任何元素，请移除'
                )
            continue
        if not value or value not in RETIRED_HOOK_VALUES.get(kind, ()):
            continue
        key = f"{kind}:{value}"
        if key in reported:
            continue
        reported.add(key)
        warnings.append(
            f'[data-{kind}="{value}"] 是已退役的钩子（对应功能已下线），选择器不再命中任何元素，请移除'
        )
    return warnings


def check_pitfalls(css: str) -> list[str]:
    """结构主题常见陷阱的启发式警告（不阻断通过）。"""
    warnings: list[str] = []
    stripped = strip_comments(css)
    for match in RULE_RE.finditer(stripped):
        selector = match.group(1).strip()
        declarations = match.group(2)
        if re.search(r"\[data-pane=[^\]]+\]\s*>\s*\*", selector) and \
                re.search(r"(?:^|;)\s*position\s*:", declarations):
            warnings.append(
                f"{selector}: 对区域内全体子项设置 position 会把绝对定位浮层"
                "（附件预览/错误条/菜单）改成流内元素——只对排布分区或明确的流内子项抬层级"
            )
        if "[data-pane=\"composer\"]" in selector and "::" not in selector:
            min_match = re.search(r"min-height\s*:\s*(\d+)", declarations)
            if min_match and float(min_match.group(1)) > 160:
                warnings.append(
                    "composer: 大 min-height 会让网格 minmax(32px, 1fr) 行吃满富余空间"
                    "（textarea 与工具栏之间出现空白）；输入框应保持内容驱动"
                )
            if re.search(r"(?:^|;)\s*(?:clip-path\s*:\s*(?!none\b)|overflow\s*:\s*hidden\b)", declarations, re.IGNORECASE):
                warnings.append(
                    "composer: 直接对 [data-pane=\"composer\"] 设 clip-path 或 overflow: hidden "
                    "会裁切内部绝对定位的斜杠/模型下拉菜单（data-composer-zone=\"popup\"）；"
                    "请改用 [data-pane=\"composer\"]::before 绘制异形外壳并保持本体 overflow: visible"
                )
        # 区域作用域覆写 --panel-bg 而未按面声明 --panel-bg-*：新契约下该面
        # 不生效（旧契约才生效），是"面板色块错误"的经典来源。
        pane_match = re.search(r"\[data-pane=\"([a-z-]+)\"\]", selector)
        if pane_match and re.search(r"(?:^|;)\s*--panel-bg\s*:", declarations):
            pane = pane_match.group(1)
            # 只有这六面在壁纸模式下读 --panel-bg-* 分解 token。其余区域（含
            # question-panel / task-panel / memory-panel —— 它们读 --surface）
            # 覆写 --panel-bg 只会波及区域内读该 token 的子控件。
            expected = {
                "sidebar": "--panel-bg-sidebar",
                "topbar": "--panel-bg-topbar",
                "composer": "--panel-bg-composer",
                "settings-dialog": "--panel-bg-dialog",
                "permission-dialog": "--panel-bg-dialog",
                "command-palette": "--panel-bg-dialog",
                "image-lightbox": "--panel-bg-dialog",
                "preview": "--panel-bg-preview",
                "personal-drawer": "--panel-bg-drawer",
            }.get(pane)
            if expected and not re.search(rf"{expected}\s*:", declarations):
                warnings.append(
                    f"[data-pane=\"{pane}\"] 仅覆写了 --panel-bg：壁纸模式下该面底色读 "
                    f"{expected}（应同时/改用该面 token）；若仅兼容旧包请双值同声明"
                )
            elif expected is None:
                warnings.append(
                    f"[data-pane=\"{pane}\"] 覆写 --panel-bg 影响区域内所有读该 token 的"
                    "子控件底色；该区域在壁纸模式下无对应面 token（question-panel / task-panel /"
                    " memory-panel 的面底色走 --surface），请确认确有把握"
                )
    if re.search(r"@keyframes\b", stripped, re.IGNORECASE) and "data-ui-motion" not in stripped:
        warnings.append(
            "动画卫生：检测到 @keyframes 但未适配 [data-ui-motion=\"off\"]；"
            "应用的「界面动效」关闭开关只停内置类名动画，主题动画建议加上 :not([data-ui-motion=\"off\"])"
        )
    # 重切图气泡画框/外挂角饰溢出提醒：.message 默认 overflow: var(--message-overflow, hidden)
    has_bubble_overhang = False
    for match in RULE_RE.finditer(stripped):
        sel = match.group(1)
        decls = match.group(2)
        if '[data-part="bubble"]' not in sel:
            continue
        if re.search(r"border-image-outset\s*:", decls, re.IGNORECASE):
            has_bubble_overhang = True
            break
        if "::" in sel:
            if re.search(r"(?:^|;)\s*inset\s*:\s*-\d+", decls, re.IGNORECASE):
                has_bubble_overhang = True
                break
            for edge_match in re.finditer(r"(?:^|;)\s*(?:top|right|bottom|left)\s*:\s*-(\d+(?:\.\d+)?)px", decls, re.IGNORECASE):
                if float(edge_match.group(1)) >= 14.0:
                    has_bubble_overhang = True
                    break
            if has_bubble_overhang:
                break
    if has_bubble_overhang and "--message-overflow" not in stripped and not re.search(
        r"\[data-role=[^\]]+\][^{]*\{[^}]*overflow\s*:\s*visible", stripped, re.IGNORECASE | re.DOTALL
    ):
        warnings.append(
            "气泡外扩装饰提醒：检测到 [data-part=\"bubble\"] 使用外扩画框或大负偏移伪元素，但未声明 --message-overflow: visible；"
            "默认 .message 为 overflow: hidden，外挂灯笼/藤蔓/铭牌可能被裁切"
        )
    return warnings


EXTRA_CONTRAST_PAIRS = (
    ("--success", "--success-soft", 4.5, "成功徽标前景"),
    ("--warning", "--warning-soft", 4.5, "警告徽标前景"),
    ("--danger", "--danger-soft", 4.5, "危险徽标前景"),
    ("--text-muted", "--surface-muted", 4.5, "次表面弱文本"),
)


def check_extra_contrast_warnings(variables: dict[str, dict[str, str]], partial: bool = False) -> list[str]:
    """额外正文/徽标组合的柔和警告（不阻断旧主题通过，但帮新主题避开偏浅的状态字）。"""
    warnings: list[str] = []
    for mode in ("light", "dark"):
        for foreground, background, target, label in EXTRA_CONTRAST_PAIRS:
            if partial and not (foreground in variables[mode] and background in variables[mode]):
                continue
            foreground_color = resolve_color(foreground, mode, variables, background)
            background_color = resolve_color(background, mode, variables)
            if foreground_color is None or background_color is None:
                continue
            value = contrast(foreground_color, background_color)
            if value < target:
                warnings.append(f"{mode}: {foreground} 在 {background} 上为 {value:.2f}:1，建议 ≥ {target:.1f}:1（{label}）")
    return warnings


def check_wallpaper_resolution(css: str, css_path: Path, allow_missing: bool) -> list[str]:
    """壁纸宽度过小在 1080p/2K 屏幕上会被浏览器双线性放大而发糊，给出提醒。"""
    warnings: list[str] = []
    if allow_missing:
        return warnings
    try:
        from PIL import Image  # noqa: PLC0415
    except ImportError:
        return warnings
    seen: set[str] = set()
    for match in re.finditer(r"--chat-bg-image\s*:\s*url\(\s*(['\"]?)([^'\")]+)\1\s*\)", strip_comments(css), re.IGNORECASE):
        reference = match.group(2).strip()
        if not reference or reference in seen or re.match(r"(?:data:|https?:|file:|blob:|#|var\()", reference, re.IGNORECASE):
            continue
        seen.add(reference)
        image_path = css_path.parent / reference
        if not image_path.is_file():
            continue
        try:
            with Image.open(image_path) as image:
                width, height = image.size
        except Exception:  # noqa: BLE001
            continue
        if width < 1600:
            warnings.append(
                f"{reference}: 分辨率 {width}×{height} 偏小，在 1080p/2K 窗口下 cover 放大易发糊；"
                "建议原图或 LANCZOS 预放大至宽 ≥ 2000px"
            )
    return warnings


def check_border_image(css: str, css_path: Path, allow_missing: bool) -> list[str]:
    """border-image-slice 数值必须落在素材尺寸内（Pillow 读取图片尺寸）。"""
    errors: list[str] = []
    try:
        from PIL import Image  # noqa: PLC0415
    except ImportError:
        return errors
    for match in RULE_RE.finditer(strip_comments(css)):
        declarations = match.group(2)
        slice_match = re.search(r"border-image-slice\s*:\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s+fill)?", declarations, re.IGNORECASE)
        source_match = re.search(r"border-image-source\s*:\s*url\(\s*(['\"]?)([^'\")]+)\1\s*\)", declarations, re.IGNORECASE)
        if not slice_match or not source_match:
            continue
        reference = source_match.group(2).strip()
        if re.match(r"(?:data:|https?:|file:|blob:|#|var\()", reference, re.IGNORECASE):
            continue
        image_path = css_path.parent / reference
        if allow_missing or not image_path.is_file():
            continue
        try:
            with Image.open(image_path) as image:
                width, height = image.size
        except Exception:  # noqa: BLE001 - 非图片文件跳过
            continue
        top, right, bottom, left = (float(part) for part in slice_match.groups())
        if left + right > width:
            errors.append(f"{reference}: border-image-slice 左右 {left}+{right} 超出素材宽度 {width}")
        if top + bottom > height:
            errors.append(f"{reference}: border-image-slice 上下 {top}+{bottom} 超出素材高度 {height}")
    return errors


def check_assets(css: str, css_path: Path, allow_missing: bool) -> list[str]:
    errors: list[str] = []
    css_bytes = len(css.encode("utf-8"))
    if css_bytes > MAX_CSS_BYTES:
        errors.append(f"主题 CSS 超过 {MAX_CSS_BYTES // 1024} KB 上限（当前 {css_bytes // 1024} KB）")
    seen_files: dict[Path, str] = {}
    for match in URL_RE.finditer(strip_comments(css)):
        reference = match.group(2).strip()
        if not reference or reference.lower() in ("none",) or re.match(r"(?:data:|https?:|file:|blob:|#|var\()", reference, re.IGNORECASE):
            continue
        if "base64" in reference.lower():
            errors.append("壁纸/图片 URL 内嵌了 base64 数据；请在 CSS 中保留相对路径并单独导入图片文件")
            continue
        asset_path = css_path.parent / reference
        if not asset_path.is_file():
            if not allow_missing:
                errors.append(f"相对路径资产不存在：{reference}")
            continue
        seen_files.setdefault(asset_path.resolve(), reference)
    total_bytes = 0
    for resolved_path, reference in seen_files.items():
        size = resolved_path.stat().st_size
        cap = MAX_VIDEO_FILE_BYTES if resolved_path.suffix.lower() in VIDEO_ASSET_EXTS else MAX_ASSET_FILE_BYTES
        if size > cap:
            errors.append(
                f"资产 {reference} 超过单文件 {cap // (1024 * 1024)} MB 上限（当前 {size / (1024 * 1024):.2f} MB）"
            )
        total_bytes += size
    if total_bytes > MAX_SCOPE_ASSET_BYTES:
        errors.append(
            f"主题资产合计超过 {MAX_SCOPE_ASSET_BYTES // (1024 * 1024)} MB 上限（当前 {total_bytes / (1024 * 1024):.2f} MB）"
        )
    return errors


def check_theme(path: Path, allow_missing_assets: bool) -> tuple[list[str], list[str]]:
    css = path.read_text(encoding="utf-8")
    # The type marker lives in a header comment, so match the raw text (comment
    # stripping would remove it).
    structural = bool(STRUCTURAL_TYPE_RE.search(css))
    variables = parse_variables(css)
    errors: list[str] = []
    if structural:
        errors.extend(check_contrast(variables, partial=True))
    else:
        for mode in ("light", "dark"):
            missing = [name for name in EXPECTED_VARIABLES if name not in variables[mode]]
            if missing:
                errors.append(f"{mode}: 缺少 {len(missing)} 个变量：{', '.join(missing)}")
        errors.extend(check_contrast(variables))
    errors.extend(check_layers(css))
    errors.extend(check_hooks(css, declared_layer_names(css)))
    errors.extend(check_border_image(css, path, allow_missing_assets))
    if re.search(r"color-mix\s*\(", strip_comments(css), re.IGNORECASE):
        errors.append("主题使用了 color-mix()；请输出最终的 rgb()/rgba()/hex 值以保证内嵌 Chromium 兼容")
    errors.extend(check_assets(css, path, allow_missing_assets))
    warnings = (
        check_pitfalls(css)
        + check_retired_hooks(css)
        + check_extra_contrast_warnings(variables, partial=structural)
        + check_wallpaper_resolution(css, path, allow_missing_assets)
    )
    return errors, warnings


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验一份 CA 主题 CSS 文件。")
    parser.add_argument("theme", type=Path, help="主题 CSS 路径")
    parser.add_argument("--allow-missing-assets", action="store_true", help="相对路径壁纸文件不在 CSS 旁时不报错")
    args = parser.parse_args(argv)

    if not args.theme.is_file():
        print(f"[错误] CSS 文件不存在：{args.theme}", file=sys.stderr)
        return 2
    try:
        errors, warnings = check_theme(args.theme, args.allow_missing_assets)
    except UnicodeDecodeError as error:
        print(f"[错误] CSS 必须为 UTF-8 编码：{error}", file=sys.stderr)
        return 2
    for warning in warnings:
        print(f"[警告] {warning}")
    if errors:
        for error in errors:
            print(f"[错误] {error}")
        return 1
    if STRUCTURAL_TYPE_RE.search(args.theme.read_text(encoding="utf-8")):
        print(f"[通过] {args.theme}: 结构主题，已定义颜色对对比度、装饰层名与可移植性检查全部通过")
    else:
        print(f"[通过] {args.theme}: 每种模式 {len(EXPECTED_VARIABLES)} 个变量，对比度与可移植性检查全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
