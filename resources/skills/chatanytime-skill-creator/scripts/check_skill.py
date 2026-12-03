#!/usr/bin/env python3
"""ChatAnyTime（PiDesktop）Skill 零依赖静态校验器。

用法：
  python check_skill.py <skill-dir> [--json]

检查项与 ChatAnyTime 运行时（skill-catalog.ts / skill-inspect.ts / skill-store-install.ts）保持同口径：
- 目录名 slug 合法性与 Windows 保留名；
- SKILL.md 精确大小写、UTF-8 编码、frontmatter 语法（支持单行/多行/disable-model-invocation）；
- description 存在性、尖括号、长度（>500 告警 / >1024 报错）；
- 正文行数（>500 告警）与内联相对路径引用存在性；
- 目录清洁度（禁 __pycache__ / .pyc / node_modules / .git）与商店体积/数量上限；
- Python 脚本 Windows UTF-8 编码隐患提醒。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ALLOWED_FRONTMATTER_KEYS = {
    "name",
    "description",
    "disable-model-invocation",
    "disablemodelinvocation",
    "license",
    "allowed-tools",
    "metadata",
    "compatibility",
}

WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}

FORBIDDEN_DIRS = {"__pycache__", "node_modules", ".git", ".svn", ".hg", ".venv", "venv"}
JUNK_FILES = {".DS_Store", "Thumbs.db", "desktop.ini"}

STORE_FILE_MAX_BYTES = 1024 * 1024          # 1 MB（商店单文件硬限）
HARD_FILE_MAX_BYTES = 8 * 1024 * 1024       # 8 MB
TOTAL_MAX_BYTES = 32 * 1024 * 1024          # 32 MB
MAX_FILE_COUNT = 200
MAX_RELATIVE_PATH_LEN = 400
MAX_SLUG_LEN = 96
DESC_WARN_CHARS = 500
DESC_MAX_CHARS = 1024
BODY_WARN_LINES = 500

FRONTMATTER_RE = re.compile(r"^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)")
BLOCK_SCALAR_RE = re.compile(r"^([>|])([+-]?\d*|\d*[+-]?)\s*(?:#.*)?$")
KEY_LINE_RE = re.compile(r"^([A-Za-z0-9_-]+)\s*:(.*)$")
REL_REF_RE = re.compile(r"`((?:scripts|references|assets|agents|eval-viewer)/[A-Za-z0-9_./-]+)`")
PY_OPEN_TEXT_RE = re.compile(r"\.(?:read_text|write_text)\(\s*\)")


def is_windows_reserved(segment: str) -> bool:
    base = segment.split(".", 1)[0]
    return base.upper() in WINDOWS_RESERVED_NAMES


def unquote_scalar(raw: str) -> str:
    text = raw.strip()
    if len(text) >= 2 and text.startswith('"') and text.endswith('"'):
        return re.sub(
            r'\\(["\\nrt])',
            lambda m: {"n": "\n", "r": "\r", "t": "\t"}.get(m.group(1), m.group(1)),
            text[1:-1],
        )
    if len(text) >= 2 and text.startswith("'") and text.endswith("'"):
        return text[1:-1].replace("''", "'")
    return text


def collect_block_scalar(lines: list[str], start: int, style: str) -> tuple[str, int]:
    collected: list[str] = []
    idx = start
    base_indent: int | None = None
    while idx < len(lines):
        raw = lines[idx]
        if raw.strip() == "":
            collected.append("")
            idx += 1
            continue
        m = re.match(r"^([ \t]+)", raw)
        if not m:
            break
        indent = len(m.group(1))
        if base_indent is None:
            base_indent = indent
        if indent < base_indent:
            break
        collected.append(raw[base_indent:])
        idx += 1
    while collected and collected[-1] == "":
        collected.pop()
    while collected and collected[0] == "":
        collected.pop(0)
    if not collected:
        return "", idx
    if style == "|":
        return "\n".join(collected).strip(), idx
    paragraphs: list[str] = []
    current: list[str] = []
    for line in collected:
        if line.strip() == "":
            if current:
                paragraphs.append(" ".join(current))
                current = []
        else:
            current.append(line.strip())
    if current:
        paragraphs.append(" ".join(current))
    return "\n".join(paragraphs).strip(), idx


def parse_frontmatter(content: str) -> tuple[dict[str, str], list[str], bool]:
    """解析 YAML frontmatter；返回 (fields, multiline_keys, has_frontmatter)。"""
    match = FRONTMATTER_RE.match(content)
    if not match:
        return {}, [], False
    lines = match.group(1).splitlines()
    fields: dict[str, str] = {}
    multiline_keys: list[str] = []
    idx = 0
    while idx < len(lines):
        raw_line = lines[idx]
        trimmed = raw_line.strip()
        if not trimmed or trimmed.startswith("#"):
            idx += 1
            continue
        if raw_line[0] in (" ", "\t"):
            idx += 1
            continue
        km = KEY_LINE_RE.match(raw_line)
        if not km:
            idx += 1
            continue
        key = km.group(1).lower()
        rest = km.group(2).strip()
        bm = BLOCK_SCALAR_RE.match(rest)
        if bm:
            val, idx = collect_block_scalar(lines, idx + 1, bm.group(1))
            multiline_keys.append(key)
        else:
            parts = [rest] if rest else []
            idx += 1
            if key in ("name", "description"):
                while idx < len(lines):
                    nxt = lines[idx]
                    if not nxt.strip() or nxt[0] not in (" ", "\t"):
                        break
                    if nxt.strip().startswith("#"):
                        idx += 1
                        continue
                    parts.append(nxt.strip())
                    idx += 1
            val = unquote_scalar(" ".join(parts))
        fields[key] = val
    return fields, multiline_keys, True


def check_skill(skill_dir: Path) -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    info: dict[str, object] = {}

    if not skill_dir.exists():
        return {"ok": False, "errors": [f"目录不存在：{skill_dir}"], "warnings": [], "info": {}}
    if not skill_dir.is_dir():
        return {"ok": False, "errors": [f"路径不是目录：{skill_dir}"], "warnings": [], "info": {}}

    slug = skill_dir.name
    info["slug"] = slug
    if len(slug) > MAX_SLUG_LEN or not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", slug) or slug.endswith("."):
        errors.append(f"目录名 slug「{slug}」不规范：应以字母/数字开头，仅含字母、数字、点、下划线或短横线，且长度 ≤ {MAX_SLUG_LEN}、不以点结尾")
    if is_windows_reserved(slug):
        errors.append(f"目录名「{slug}」命中 Windows 保留设备名，必须改名")

    # 检查精确大小写的 SKILL.md（防止在 Windows 误写成 skill.md，跨平台或商店校验会失败）
    top_names = {entry.name for entry in skill_dir.iterdir()}
    skill_md = skill_dir / "SKILL.md"
    if "SKILL.md" not in top_names:
        lower_match = next((n for n in top_names if n.lower() == "skill.md"), None)
        if lower_match:
            errors.append(f"文件名大小写错误：发现了「{lower_match}」，必须精确命名为 SKILL.md")
        else:
            errors.append("缺少必需文件 SKILL.md")
        return {"ok": False, "errors": errors, "warnings": warnings, "info": info}

    try:
        raw_bytes = skill_md.read_bytes()
    except OSError as exc:
        return {"ok": False, "errors": [f"读取 SKILL.md 失败：{exc}"], "warnings": warnings, "info": info}

    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        warnings.append("SKILL.md 包含 UTF-8 BOM 头，建议改为无 BOM 的 UTF-8 保存")

    try:
        content = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        errors.append(f"SKILL.md 不是合法 UTF-8 编码：{exc}")
        return {"ok": False, "errors": errors, "warnings": warnings, "info": info}

    fields, multiline_keys, has_fm = parse_frontmatter(content)
    lines_count = len(content.splitlines())
    info["lines"] = lines_count

    if not has_fm:
        errors.append("SKILL.md 缺少 YAML frontmatter（必须以 --- 开头并闭合）")
    else:
        unexpected = sorted(set(fields.keys()) - ALLOWED_FRONTMATTER_KEYS)
        if unexpected:
            warnings.append(f"frontmatter 包含非常规字段：{', '.join(unexpected)}（ChatAnyTime 仅识别 name / description / disable-model-invocation）")

        name = fields.get("name", "").strip()
        description = fields.get("description", "").strip()
        disable_model = (
            fields.get("disable-model-invocation", "").strip().lower() == "true"
            or fields.get("disablemodelinvocation", "").strip().lower() == "true"
        )
        info["name"] = name or slug
        info["description_chars"] = len(description)
        info["disable_model_invocation"] = disable_model

        if not name:
            warnings.append(f"frontmatter 缺少 name 字段（运行时将回退为目录名 {slug}）")
        elif len(name) > 64:
            errors.append(f"name 过长（{len(name)} 字），上限 64 字")

        if not description:
            if disable_model:
                warnings.append("description 为空（虽已设 disable-model-invocation: true，但建议仍写一句简介方便设置页与 `/` 菜单辨识）")
            else:
                errors.append("frontmatter 缺少 description：模型依赖 description 决定是否自动触发")
        else:
            if "<" in description or ">" in description:
                errors.append("description 不应包含尖括号 < 或 >（可能干扰系统提示标签结构）")
            if len(description) > DESC_MAX_CHARS:
                errors.append(f"description 超过硬上限（{len(description)} 字 > {DESC_MAX_CHARS} 字），请精简")
            elif len(description) > DESC_WARN_CHARS:
                warnings.append(f"description 偏长（{len(description)} 字，建议 ≤ {DESC_WARN_CHARS} 字），会持续占用每轮系统提示前缀")

        if "description" in multiline_keys:
            warnings.append("description 使用了 YAML 多行块（> 或 |）：ChatAnyTime 已支持，但改为单行兼容性更好")

    if lines_count > BODY_WARN_LINES:
        warnings.append(f"SKILL.md 共 {lines_count} 行（建议 ≤ {BODY_WARN_LINES} 行）：可把详细规范、长示例或大表拆到 references/ 按需加载")

    # 检查 SKILL.md 引用的相对路径是否存在
    for ref in sorted(set(REL_REF_RE.findall(content))):
        if any(token in ref for token in ("<", ">", "*", "{", "}")):
            continue
        if not (skill_dir / ref).exists():
            warnings.append(f"SKILL.md 引用了 `{ref}`，但目录中未找到该文件")

    # 扫描目录树：清洁度、路径安全、体量与脚本编码隐患
    file_count = 0
    total_bytes = 0
    for path in sorted(skill_dir.rglob("*")):
        rel = path.relative_to(skill_dir)
        parts = rel.parts
        rel_posix = rel.as_posix()

        if any(part in FORBIDDEN_DIRS for part in parts):
            if path.is_dir() and path.name in FORBIDDEN_DIRS:
                errors.append(f"发现禁止随包分发的目录：{rel_posix}（请清理）")
            continue

        if path.is_dir():
            continue

        if path.name.lower().endswith(".pyc"):
            errors.append(f"发现 Python 字节码残留：{rel_posix}（请删除）")
            continue
        if path.name in JUNK_FILES:
            warnings.append(f"发现系统垃圾文件：{rel_posix}（建议删除）")
            continue

        file_count += 1
        size = path.stat().st_size
        total_bytes += size

        if len(rel_posix) > MAX_RELATIVE_PATH_LEN:
            errors.append(f"相对路径过长（>{MAX_RELATIVE_PATH_LEN}）：{rel_posix}")
        if ":" in rel_posix or re.search(r'["*<>|]', rel_posix) or re.search(r"[. ]$", rel_posix):
            errors.append(f"相对路径含非法字符或结尾点/空格：{rel_posix}")
        if any(is_windows_reserved(seg) for seg in parts):
            errors.append(f"路径段命中 Windows 保留设备名：{rel_posix}")

        if size > HARD_FILE_MAX_BYTES:
            errors.append(f"文件超过 8 MB 硬上限（{size / 1024 / 1024:.1f} MB）：{rel_posix}")
        elif size > STORE_FILE_MAX_BYTES:
            warnings.append(f"文件超过 Skill 商店单文件 1 MB 限制（{size / 1024 / 1024:.2f} MB）：{rel_posix}（本地使用无碍，上架商店会被拒）")

        if path.suffix.lower() == ".py":
            try:
                py_text = path.read_text(encoding="utf-8")
                if PY_OPEN_TEXT_RE.search(py_text):
                    warnings.append(f"Python 脚本 `{rel_posix}` 调用了无 encoding 参数的 read_text()/write_text()，中文 Windows 上可能触发 GBK 编码报错")
            except UnicodeDecodeError:
                errors.append(f"Python 脚本不是合法 UTF-8：{rel_posix}")

    info["file_count"] = file_count
    info["total_bytes"] = total_bytes

    if file_count > MAX_FILE_COUNT:
        errors.append(f"文件总数超限（{file_count} > {MAX_FILE_COUNT}）")
    if total_bytes > TOTAL_MAX_BYTES:
        errors.append(f"目录总大小超限（{total_bytes / 1024 / 1024:.1f} MB > 32 MB）")

    return {"ok": len(errors) == 0, "errors": errors, "warnings": warnings, "info": info}


def main() -> None:
    parser = argparse.ArgumentParser(description="ChatAnyTime Skill 静态校验器（零依赖）")
    parser.add_argument("skill_dir", type=Path, help="目标 Skill 目录路径")
    parser.add_argument("--json", action="store_true", dest="as_json", help="以 JSON 格式输出结果")
    args = parser.parse_args()

    result = check_skill(args.skill_dir.resolve())
    if args.as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        info = result["info"]
        status = "通过" if result["ok"] else "未通过"
        print(f"Skill 校验{status}：{args.skill_dir.resolve()}")
        if info:
            print(
                f"  名称: {info.get('name', '-')} | 目录: {info.get('slug', '-')} | "
                f"SKILL.md: {info.get('lines', 0)} 行 | 描述: {info.get('description_chars', 0)} 字 | "
                f"文件数: {info.get('file_count', 0)}"
            )
        for err in result["errors"]:
            print(f"  [ERROR] {err}")
        for warn in result["warnings"]:
            print(f"  [WARN]  {warn}")
        if result["ok"] and not result["warnings"]:
            print("  无错误，无警告。")

    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
