#!/usr/bin/env python3
"""CA 主题美术资产工程工具（去背抠图 / 九宫格量片 / 图标切表 / 壁纸锐化 / 镜像与暗色压暗）。

专为重切图拟物、像素艺术、二次元插画与游戏 HUD 类 CA 主题设计，依赖 Pillow（`pip install pillow`）。

子命令速览：
  cutout      边缘连通去背抠图（不误伤主体内部同色高光），支持九宫格中空挖孔与像素硬边模式
  slice9      自动测量透明镂空九宫格画框的 border-image-slice 坐标并输出可直接粘贴的 CSS
  slice-grid  按行列把 AI 生成的 N×M 图标表切分为独立透明方图标，可选同步生成图标替换 CSS
  upscale     壁纸高分预放大（插画 LANCZOS+轻 USM / 像素整数倍 NEAREST）并采样左中阅读带亮度
  mirror      由单枚角饰自动派生四向镜像（-tl/-tr/-bl/-br）及暗色模式预压暗变体
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from collections import deque
from pathlib import Path
from typing import Iterable


MAX_IMAGE_BYTES = 8 * 1024 * 1024


def require_pillow():
    try:
        from PIL import Image, ImageEnhance, ImageFilter  # noqa: PLC0415
    except ImportError:
        print("[错误] 需要安装 Pillow 才能运行资产处理脚本：pip install pillow", file=sys.stderr)
        raise SystemExit(2)
    return Image, ImageEnhance, ImageFilter


def parse_rgb(spec: str) -> tuple[int, int, int]:
    cleaned = spec.strip()
    if cleaned.startswith("#"):
        digits = cleaned[1:]
        if len(digits) == 3:
            digits = "".join(ch * 2 for ch in digits)
        if len(digits) != 6:
            raise ValueError(f"无效颜色值：{spec}")
        return (int(digits[0:2], 16), int(digits[2:4], 16), int(digits[4:6], 16))
    parts = [part.strip() for part in cleaned.split(",")]
    if len(parts) != 3:
        raise ValueError(f"无效颜色值：{spec}（应为 #RRGGBB 或 R,G,B）")
    rgb = tuple(max(0, min(255, int(part))) for part in parts)
    return (rgb[0], rgb[1], rgb[2])


def color_dist(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def sample_border_bg(rgba_img) -> tuple[int, int, int]:
    """从四边像素中位数采样外围底色，对少量边角噪点鲁棒。"""
    w, h = rgba_img.size
    px = rgba_img.load()
    samples: list[tuple[int, int, int]] = []
    step_x = max(1, w // 64)
    step_y = max(1, h // 64)
    for x in range(0, w, step_x):
        for y in (0, h - 1):
            r, g, b, a = px[x, y]
            if a > 16:
                samples.append((r, g, b))
    for y in range(0, h, step_y):
        for x in (0, w - 1):
            r, g, b, a = px[x, y]
            if a > 16:
                samples.append((r, g, b))
    if not samples:
        return (128, 128, 128)
    return (
        int(statistics.median(c[0] for c in samples)),
        int(statistics.median(c[1] for c in samples)),
        int(statistics.median(c[2] for c in samples)),
    )


def flood_clear(
    rgba_img,
    seeds: Iterable[tuple[int, int]],
    bg_rgb: tuple[int, int, int],
    tolerance: float,
    feather: float,
    pixel_mode: bool,
) -> int:
    """从种子点出发做 4 邻域连通去背；半透明过渡带同步去白边/灰边（defringe）。"""
    w, h = rgba_img.size
    px = rgba_img.load()
    visited = bytearray(w * h)
    queue: deque[tuple[int, int]] = deque()

    soft_limit = tolerance if pixel_mode else tolerance + max(0.0, feather)

    for sx, sy in seeds:
        if 0 <= sx < w and 0 <= sy < h:
            idx = sy * w + sx
            if not visited[idx]:
                r, g, b, a = px[sx, sy]
                if a == 0 or color_dist((r, g, b), bg_rgb) <= tolerance:
                    visited[idx] = 1
                    queue.append((sx, sy))

    cleared = 0
    edge_candidates: list[tuple[int, int]] = []
    while queue:
        x, y = queue.popleft()
        px[x, y] = (0, 0, 0, 0)
        cleared += 1
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if visited[nidx]:
                    continue
                r, g, b, a = px[nx, ny]
                if a == 0:
                    visited[nidx] = 1
                    queue.append((nx, ny))
                    continue
                d = color_dist((r, g, b), bg_rgb)
                if d <= tolerance:
                    visited[nidx] = 1
                    queue.append((nx, ny))
                elif not pixel_mode and d <= soft_limit:
                    visited[nidx] = 1
                    edge_candidates.append((nx, ny))

    if not pixel_mode and feather > 0:
        for ex, ey in edge_candidates:
            r, g, b, a = px[ex, ey]
            d = color_dist((r, g, b), bg_rgb)
            ratio = max(0.0, min(1.0, (d - tolerance) / feather))
            new_a = int(round(a * ratio))
            # 轻度去除残留底色染色（color decontamination）
            if 0 < ratio < 1.0:
                dr = int(max(0, min(255, round((r - bg_rgb[0] * (1.0 - ratio)) / max(ratio, 0.25)))))
                dg = int(max(0, min(255, round((g - bg_rgb[1] * (1.0 - ratio)) / max(ratio, 0.25)))))
                db = int(max(0, min(255, round((b - bg_rgb[2] * (1.0 - ratio)) / max(ratio, 0.25)))))
                px[ex, ey] = (dr, dg, db, new_a)
            else:
                px[ex, ey] = (r, g, b, new_a)

    return cleared


def trim_and_pad(rgba_img, pad: int = 0):
    Image, _, _ = require_pillow()
    bbox = rgba_img.getbbox()
    if bbox is None:
        return rgba_img
    cropped = rgba_img.crop(bbox)
    if pad <= 0:
        return cropped
    cw, ch = cropped.size
    canvas = Image.new("RGBA", (cw + pad * 2, ch + pad * 2), (0, 0, 0, 0))
    canvas.paste(cropped, (pad, pad), cropped)
    return canvas


def parse_size(spec: str) -> tuple[int, int]:
    parts = spec.lower().split("x")
    if len(parts) != 2:
        raise ValueError(f"无效尺寸：{spec}（应为 WxH，例如 256x256）")
    return (max(1, int(parts[0])), max(1, int(parts[1])))


def save_image(img, out_path: Path, lossless: bool = True, quality: int = 92) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    suffix = out_path.suffix.lower()
    if suffix == ".webp":
        if lossless:
            img.save(out_path, format="WEBP", lossless=True, method=6)
        else:
            img.save(out_path, format="WEBP", quality=quality, method=6)
    elif suffix in (".jpg", ".jpeg"):
        img.convert("RGB").save(out_path, format="JPEG", quality=quality)
    else:
        img.save(out_path, format="PNG", optimize=True)
    return out_path.stat().st_size


def cmd_cutout(args: argparse.Namespace) -> int:
    Image, _, _ = require_pillow()
    src = Path(args.input)
    dst = Path(args.output)
    with Image.open(src) as opened:
        img = opened.convert("RGBA")

    w, h = img.size
    bg_rgb = sample_border_bg(img) if args.bg.lower() == "auto" else parse_rgb(args.bg)
    border_seeds = [(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)]
    outer_cleared = flood_clear(img, border_seeds, bg_rgb, args.tolerance, args.feather, args.pixel)

    hole_cleared = 0
    if args.interior_hole:
        cx, cy = w // 2, h // 2
        if args.hole_bg:
            hole_rgb = parse_rgb(args.hole_bg)
        else:
            cr, cg, cb, ca = img.getpixel((cx, cy))
            hole_rgb = (cr, cg, cb) if ca > 16 else bg_rgb
        hole_seeds = [
            (cx, cy),
            (max(0, cx - 2), cy),
            (min(w - 1, cx + 2), cy),
            (cx, max(0, cy - 2)),
            (cx, min(h - 1, cy + 2)),
        ]
        hole_cleared = flood_clear(img, hole_seeds, hole_rgb, args.hole_tolerance or args.tolerance, args.feather, args.pixel)

    if args.trim:
        img = trim_and_pad(img, args.pad)

    if args.max_size:
        mw, mh = parse_size(args.max_size)
        resample = Image.Resampling.NEAREST if args.pixel else Image.Resampling.LANCZOS
        img.thumbnail((mw, mh), resample)

    size_bytes = save_image(img, dst, lossless=not args.lossy, quality=args.quality)
    print(f"[cutout] {src.name} -> {dst} ({img.width}x{img.height}, {size_bytes / 1024:.1f} KB)")
    print(f"  底色={bg_rgb} 外围清除={outer_cleared}px" + (f" 中空挖孔={hole_cleared}px" if args.interior_hole else ""))
    if size_bytes > MAX_IMAGE_BYTES:
        print(f"[警告] 文件超过 CA 单图 8 MB 上限（{size_bytes / 1024 / 1024:.2f} MB），建议加 --lossy 或 --max-size", file=sys.stderr)
    return 0


def measure_hollow_window(rgba_img, alpha_threshold: int = 24) -> tuple[int, int, int, int] | None:
    """从中心点向四向射线 + 连通域扫描九宫格透明镂空窗口，返回 (top, right, bottom, left) 边厚。"""
    w, h = rgba_img.size
    px = rgba_img.load()
    cx, cy = w // 2, h // 2
    if px[cx, cy][3] > alpha_threshold:
        return None

    visited = bytearray(w * h)
    queue: deque[tuple[int, int]] = deque([(cx, cy)])
    visited[cy * w + cx] = 1
    min_x = max_x = cx
    min_y = max_y = cy
    touches_edge = False

    while queue:
        x, y = queue.popleft()
        if x == 0 or y == 0 or x == w - 1 or y == h - 1:
            touches_edge = True
        if x < min_x:
            min_x = x
        if x > max_x:
            max_x = x
        if y < min_y:
            min_y = y
        if y > max_y:
            max_y = y
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not visited[nidx] and px[nx, ny][3] <= alpha_threshold:
                    visited[nidx] = 1
                    queue.append((nx, ny))

    if touches_edge:
        return None

    # 切线至少比镂空边缘外扩 1px，避免把内缘锯齿拉伸到中心区
    top = min(h // 2, min_y + 1)
    left = min(w // 2, min_x + 1)
    bottom = min(h - top, h - max_y)
    right = min(w - left, w - max_x)
    return (top, right, bottom, left)


def cmd_slice9(args: argparse.Namespace) -> int:
    Image, _, _ = require_pillow()
    src = Path(args.input)
    with Image.open(src) as opened:
        img = opened.convert("RGBA")

    if args.cutout_bg:
        w, h = img.size
        bg_rgb = sample_border_bg(img) if args.cutout_bg.lower() == "auto" else parse_rgb(args.cutout_bg)
        border_seeds = [(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)]
        flood_clear(img, border_seeds, bg_rgb, args.tolerance, 0 if args.pixel else 10, args.pixel)
        cx, cy = w // 2, h // 2
        cr, cg, cb, ca = img.getpixel((cx, cy))
        hole_rgb = (cr, cg, cb) if ca > 16 else bg_rgb
        flood_clear(img, [(cx, cy)], hole_rgb, args.tolerance, 0 if args.pixel else 10, args.pixel)
        img = trim_and_pad(img, 0)

    if args.export_scale and args.export_scale != 1.0:
        nw = max(4, int(round(img.width * args.export_scale)))
        nh = max(4, int(round(img.height * args.export_scale)))
        resample = Image.Resampling.NEAREST if args.pixel else Image.Resampling.LANCZOS
        img = img.resize((nw, nh), resample)

    if args.out:
        save_image(img, Path(args.out), lossless=True)

    w, h = img.size
    measured = measure_hollow_window(img, alpha_threshold=args.alpha_threshold)
    if measured is None:
        print(
            f"[错误] {src.name} ({w}x{h}) 中心区域未检测到闭合透明镂空窗；"
            "请先用 `cutout --interior-hole` 或给 `slice9` 传 `--cutout-bg auto` 挖空中窗。",
            file=sys.stderr,
        )
        return 1

    top, right, bottom, left = measured
    if args.target_border:
        avg = max(1.0, (top + right + bottom + left) / 4.0)
        scale = args.target_border / avg
    else:
        scale = args.css_scale

    bw_top = max(4, int(round(top * scale)))
    bw_right = max(4, int(round(right * scale)))
    bw_bottom = max(4, int(round(bottom * scale)))
    bw_left = max(4, int(round(left * scale)))
    safe_min_height = bw_top + bw_bottom + 24

    asset_ref = args.asset_ref or (Path(args.out).as_posix() if args.out else f"assets/{src.name}")
    selector = args.selector
    is_bubble = 'data-part="bubble"' in selector
    is_composer = 'data-pane="composer"' in selector
    overflow_header = ":root { --message-overflow: visible; }\n" if is_bubble else ""
    extra_body = "  overflow: visible; /* 切勿改为 hidden，避免裁切下拉菜单 */\n" if is_composer else f"  min-height: {safe_min_height}px;\n"
    css_snippet = (
        f"/* 实测素材 {w}x{h} · slice={top} {right} {bottom} {left} */\n"
        f"{overflow_header}"
        f"{selector} {{\n"
        f"  position: relative;\n"
        f"{extra_body}"
        f"  border: 0;\n"
        f"  border-radius: 0;\n"
        f"  padding: {bw_top}px {bw_right}px {bw_bottom}px {bw_left}px;\n"
        f"}}\n"
        f"{selector}::before {{\n"
        f'  content: "";\n'
        f"  position: absolute;\n"
        f"  inset: 0;\n"
        f"  z-index: 1;\n"
        f"  pointer-events: none;\n"
        f"  box-sizing: border-box;\n"
        f"  border-style: solid;\n"
        f"  border-width: {bw_top}px {bw_right}px {bw_bottom}px {bw_left}px;\n"
        f'  border-image-source: url("{asset_ref}");\n'
        f"  border-image-slice: {top} {right} {bottom} {left};\n"
        f"  border-image-width: {bw_top}px {bw_right}px {bw_bottom}px {bw_left}px;\n"
        f"  border-image-repeat: {args.repeat};\n"
        + ("  image-rendering: pixelated;\n" if args.pixel else "")
        + "}"
    )

    payload = {
        "width": w,
        "height": h,
        "slice": {"top": top, "right": right, "bottom": bottom, "left": left},
        "borderWidth": {"top": bw_top, "right": bw_right, "bottom": bw_bottom, "left": bw_left},
        "safeMinHeight": safe_min_height,
        "css": css_snippet,
    }
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"[slice9] {src.name}: {w}x{h} -> slice=({top}, {right}, {bottom}, {left}), border-width=({bw_top}, {bw_right}, {bw_bottom}, {bw_left})px")
        print(css_snippet)
    return 0


def normalize_icon_cell(cell, size: int, padding: int, pixel_mode: bool):
    Image, _, _ = require_pillow()
    trimmed = trim_and_pad(cell, 0)
    if trimmed.getbbox() is None:
        return Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = max(1, size - padding * 2)
    resample = Image.Resampling.NEAREST if pixel_mode else Image.Resampling.LANCZOS
    cw, ch = trimmed.size
    scale = min(inner / cw, inner / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = trimmed.resize((nw, nh), resample)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(resized, ((size - nw) // 2, (size - nh) // 2), resized)
    return canvas


def cmd_slice_grid(args: argparse.Namespace) -> int:
    Image, _, _ = require_pillow()
    src = Path(args.input)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as opened:
        sheet = opened.convert("RGBA")

    w, h = sheet.size
    cols, rows = args.cols, args.rows
    names = [n.strip() for n in args.names.split(",") if n.strip()] if args.names else []
    controls = [c.strip() for c in args.controls.split(",") if c.strip()] if args.controls else []
    ext = ".webp" if args.format.lower() == "webp" else ".png"

    written: list[tuple[str, Path]] = []
    idx = 0
    for r in range(rows):
        for c in range(cols):
            x0 = int(round(c * w / cols)) + args.inset
            y0 = int(round(r * h / rows)) + args.inset
            x1 = int(round((c + 1) * w / cols)) - args.inset
            y1 = int(round((r + 1) * h / rows)) - args.inset
            if x1 <= x0 or y1 <= y0:
                continue
            cell = sheet.crop((x0, y0, x1, y1))
            if not args.keep_bg:
                bg_rgb = sample_border_bg(cell) if args.bg.lower() == "auto" else parse_rgb(args.bg)
                cw, ch = cell.size
                seeds = [(x, 0) for x in range(cw)] + [(x, ch - 1) for x in range(cw)] + [(0, y) for y in range(ch)] + [(cw - 1, y) for y in range(ch)]
                flood_clear(cell, seeds, bg_rgb, args.tolerance, 0 if args.pixel else args.feather, args.pixel)
            icon = normalize_icon_cell(cell, args.size, args.padding, args.pixel)
            stem = names[idx] if idx < len(names) else f"icon-{idx + 1:02d}"
            out_path = out_dir / f"{stem}{ext}"
            save_image(icon, out_path, lossless=True)
            written.append((stem, out_path))
            idx += 1

    print(f"[slice-grid] {src.name} ({w}x{h}) -> 切出 {len(written)} 枚 {args.size}x{args.size} 图标至 {out_dir}")
    if controls:
        print("\n/* 建议图标替换 CSS（可按需调整尺寸） */")
        prefix = args.css_prefix.rstrip("/")
        for i, control in enumerate(controls):
            if i >= len(written):
                break
            _, out_path = written[i]
            ref = f"{prefix}/{out_path.name}" if prefix else out_path.name
            px_rule = " image-rendering: pixelated;" if args.pixel else ""
            if control.startswith("preview-add-"):
                print(
                    f'[data-control="{control}"] > span:first-child > svg {{ display: none; }}\n'
                    f'[data-control="{control}"] > span:first-child::before {{ content: ""; display: block; width: 18px; height: 18px; background: url("{ref}") center / contain no-repeat;{px_rule} }}'
                )
            else:
                print(
                    f'[data-control="{control}"] > svg {{ display: none; }}\n'
                    f'[data-control="{control}"]::before {{ content: ""; display: inline-block; width: 16px; height: 16px; flex: 0 0 auto; background: url("{ref}") center / contain no-repeat;{px_rule} }}'
                )
    return 0


def cmd_upscale(args: argparse.Namespace) -> int:
    Image, _, ImageFilter = require_pillow()
    src = Path(args.input)
    dst = Path(args.output)
    with Image.open(src) as opened:
        img = opened.convert("RGB")

    w, h = img.size
    if w < args.min_width:
        if args.pixel:
            factor = max(2, math.ceil(args.min_width / w))
            img = img.resize((w * factor, h * factor), Image.Resampling.NEAREST)
        else:
            scale = args.min_width / w
            img = img.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.LANCZOS)
            if not args.no_sharpen:
                img = img.filter(ImageFilter.UnsharpMask(radius=1.1, percent=48, threshold=2))

    size_bytes = save_image(img, dst, lossless=args.lossless, quality=args.quality)
    if size_bytes > MAX_IMAGE_BYTES and args.lossless and dst.suffix.lower() == ".webp":
        size_bytes = save_image(img, dst, lossless=False, quality=args.quality)
        print("[提示] 无损 WebP 超过 8 MB，已自动切换高质量有损 WebP 压缩")

    # 抽样左中 65% 阅读带中位亮度，辅助定 --pi-layer-reading-veil 透明度
    band = img.crop((0, 0, max(1, int(img.width * 0.65)), img.height)).convert("L")
    sampled = band.resize((min(200, band.width), min(120, band.height)))
    luma_values = list(sampled.get_flattened_data()) if hasattr(sampled, "get_flattened_data") else list(sampled.getdata())
    median_luma = statistics.median(luma_values) if luma_values else 128
    veil_hint = "0.24~0.38（偏暗阅读带，轻纱即可）" if median_luma < 90 else "0.42~0.58（中等亮度，建议叠阅读护眼层）" if median_luma < 170 else "0.55~0.72（高亮天空/纸面，深色模式下需压暗或浅色模式用浅雾纱）"

    print(f"[upscale] {src.name} ({w}x{h}) -> {dst} ({img.width}x{img.height}, {size_bytes / 1024:.1f} KB)")
    print(f"  左中 65% 阅读带中位亮度={median_luma:.0f}/255 -> 建议护眼层 alpha: {veil_hint}")
    if size_bytes > MAX_IMAGE_BYTES:
        print(f"[警告] 输出仍超过 8 MB（{size_bytes / 1024 / 1024:.2f} MB），请调低 --quality", file=sys.stderr)
    return 0


def cmd_mirror(args: argparse.Namespace) -> int:
    Image, ImageEnhance, _ = require_pillow()
    src = Path(args.input)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = args.stem or src.stem
    ext = src.suffix or ".webp"

    with Image.open(src) as opened:
        base = opened.convert("RGBA")

    # 统一归一化成左上角（tl）原点
    origin = args.origin.lower()
    if origin == "tr":
        tl = base.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    elif origin == "bl":
        tl = base.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    elif origin == "br":
        tl = base.transpose(Image.Transpose.ROTATE_180)
    else:
        tl = base

    variants = {
        "tl": tl,
        "tr": tl.transpose(Image.Transpose.FLIP_LEFT_RIGHT),
        "bl": tl.transpose(Image.Transpose.FLIP_TOP_BOTTOM),
        "br": tl.transpose(Image.Transpose.ROTATE_180),
    }
    written: list[str] = []
    if not args.dark_only:
        for tag, variant in variants.items():
            target = out_dir / f"{stem}-{tag}{ext}"
            save_image(variant, target, lossless=True)
            written.append(target.name)

    if args.dark:
        targets = [(f"{stem}{args.dark_suffix}{ext}", base)] if args.dark_only else [
            (f"{stem}-{tag}{args.dark_suffix}{ext}", variant) for tag, variant in variants.items()
        ]
        for filename, variant in targets:
            rgb = variant.convert("RGB")
            alpha = variant.getchannel("A")
            rgb = ImageEnhance.Brightness(rgb).enhance(args.brightness)
            rgb = ImageEnhance.Color(rgb).enhance(args.saturation)
            dark_img = rgb.convert("RGBA")
            dark_img.putalpha(alpha)
            target = out_dir / filename
            save_image(dark_img, target, lossless=True)
            written.append(target.name)

    print(f"[mirror] {src.name} -> {out_dir}: {', '.join(written)}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="CA 主题重切图/像素资产工程工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_cut = sub.add_parser("cutout", help="边缘连通去背抠图（可选中空九宫格挖孔）")
    p_cut.add_argument("input", help="源图片路径")
    p_cut.add_argument("output", help="输出透明 PNG/WebP 路径")
    p_cut.add_argument("--bg", default="auto", help="底色：auto（边缘中位数采样）或 #RRGGBB / R,G,B")
    p_cut.add_argument("--tolerance", type=float, default=34.0, help="去背色差阈值（默认 34）")
    p_cut.add_argument("--feather", type=float, default=14.0, help="边缘柔化过渡带（--pixel 时忽略）")
    p_cut.add_argument("--interior-hole", action="store_true", help="同时挖空中心区域（九宫格画框用）")
    p_cut.add_argument("--hole-bg", default="", help="中空区底色（留空则自动采样中心像素）")
    p_cut.add_argument("--hole-tolerance", type=float, default=0.0, help="中空区色差阈值（默认同 --tolerance）")
    p_cut.add_argument("--trim", action="store_true", help="裁掉外围多余透明边")
    p_cut.add_argument("--pad", type=int, default=0, help="裁剪后四周保留透明边距 px")
    p_cut.add_argument("--max-size", default="", help="等比缩放最大尺寸 WxH")
    p_cut.add_argument("--pixel", action="store_true", help="像素艺术模式：硬透明边 + NEAREST 缩放")
    p_cut.add_argument("--lossy", action="store_true", help="WebP 输出使用有损压缩")
    p_cut.add_argument("--quality", type=int, default=92, help="有损质量（默认 92）")
    p_cut.set_defaults(func=cmd_cutout)

    p_s9 = sub.add_parser("slice9", help="测量中空九宫格画框并生成 border-image CSS")
    p_s9.add_argument("input", help="九宫格画框图片路径")
    p_s9.add_argument("--cutout-bg", default="", help="若未去背，先按该底色（如 auto/#808080）自动抠外围与中空窗")
    p_s9.add_argument("--tolerance", type=float, default=34.0, help="配合 --cutout-bg 的色差阈值")
    p_s9.add_argument("--alpha-threshold", type=int, default=24, help="判定透明中空窗的 alpha 上限（默认 24）")
    p_s9.add_argument("--css-scale", type=float, default=1.0, help="border-image-width 相对像素切片的缩放比")
    p_s9.add_argument("--target-border", type=float, default=0.0, help="目标平均边框视觉厚度 px（覆盖 --css-scale）")
    p_s9.add_argument("--repeat", default="stretch", choices=("stretch", "round", "repeat"), help="border-image-repeat（像素砖推荐 round）")
    p_s9.add_argument("--selector", default='[data-role="assistant"] [data-part="bubble"]', help="生成的 CSS 目标选择器")
    p_s9.add_argument("--asset-ref", default="", help="CSS 里写入的相对路径")
    p_s9.add_argument("--out", default="", help="可选：把处理/缩放后的画框另存到此路径")
    p_s9.add_argument("--export-scale", type=float, default=1.0, help="导出前缩放倍率（默认 1.0）")
    p_s9.add_argument("--pixel", action="store_true", help="像素艺术模式（NEAREST + image-rendering: pixelated）")
    p_s9.add_argument("--json", action="store_true", help="以 JSON 格式输出坐标与 CSS")
    p_s9.set_defaults(func=cmd_slice9)

    p_grid = sub.add_parser("slice-grid", help="把 N×M 图标表切分为独立透明方图标")
    p_grid.add_argument("input", help="图标合集图路径")
    p_grid.add_argument("--cols", type=int, required=True, help="列数")
    p_grid.add_argument("--rows", type=int, required=True, help="行数")
    p_grid.add_argument("--out-dir", required=True, help="输出目录")
    p_grid.add_argument("--names", default="", help="逗号分隔输出文件名（不含扩展名）")
    p_grid.add_argument("--controls", default="", help="逗号分隔 data-control 名，同步打印图标替换 CSS")
    p_grid.add_argument("--css-prefix", default="assets/icons", help="打印 CSS 时的相对路径前缀")
    p_grid.add_argument("--size", type=int, default=64, help="归一化方画布边长 px（默认 64）")
    p_grid.add_argument("--padding", type=int, default=4, help="方画布内留白 px（默认 4）")
    p_grid.add_argument("--inset", type=int, default=2, help="每格内缩裁切 px，避开网格线（默认 2）")
    p_grid.add_argument("--bg", default="auto", help="底色：auto 或 #RRGGBB / R,G,B")
    p_grid.add_argument("--keep-bg", action="store_true", help="已是透明底时跳过去背")
    p_grid.add_argument("--tolerance", type=float, default=34.0, help="去背色差阈值")
    p_grid.add_argument("--feather", type=float, default=10.0, help="边缘柔化过渡带")
    p_grid.add_argument("--pixel", action="store_true", help="像素艺术模式（硬边 + NEAREST）")
    p_grid.add_argument("--format", default="png", choices=("png", "webp"), help="输出格式（默认 png）")
    p_grid.set_defaults(func=cmd_slice_grid)

    p_up = sub.add_parser("upscale", help="壁纸高分预放大、WebP 优化与阅读带亮度采样")
    p_up.add_argument("input", help="原壁纸路径")
    p_up.add_argument("output", help="输出路径（推荐 .webp）")
    p_up.add_argument("--min-width", type=int, default=2400, help="目标最小宽度 px（默认 2400）")
    p_up.add_argument("--pixel", action="store_true", help="像素壁纸模式：整数倍 NEAREST 放大")
    p_up.add_argument("--no-sharpen", action="store_true", help="插画模式关闭轻 USM 锐化")
    p_up.add_argument("--lossless", action="store_true", help="优先无损 WebP（超 8 MB 自动退回有损）")
    p_up.add_argument("--quality", type=int, default=90, help="有损 WebP 质量（默认 90）")
    p_up.set_defaults(func=cmd_upscale)

    p_mir = sub.add_parser("mirror", help="派生四角镜像角饰与暗色压暗变体")
    p_mir.add_argument("input", help="源角饰/立绘路径")
    p_mir.add_argument("--out-dir", required=True, help="输出目录")
    p_mir.add_argument("--stem", default="", help="输出文件名前缀（默认源文件名）")
    p_mir.add_argument("--origin", default="tl", choices=("tl", "tr", "bl", "br"), help="源角饰所在角（默认 tl）")
    p_mir.add_argument("--dark", action="store_true", help="同步生成暗色压暗变体")
    p_mir.add_argument("--dark-only", action="store_true", help="仅生成暗色压暗变体，不切四角镜像")
    p_mir.add_argument("--dark-suffix", default="-dark", help="暗色变体后缀（默认 -dark）")
    p_mir.add_argument("--brightness", type=float, default=0.84, help="暗色亮度系数（默认 0.84）")
    p_mir.add_argument("--saturation", type=float, default=0.92, help="暗色饱和度系数（默认 0.92）")
    p_mir.set_defaults(func=cmd_mirror)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
