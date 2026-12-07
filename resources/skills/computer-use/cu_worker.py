#!/usr/bin/env python3
"""
PiDesktop computer-use 常驻 Python Worker（stdio NDJSON 长连接）

为什么需要它：
- 消除每次 computer_* 工具调用 150ms+ 的 Python 冷启动与 pywin32/PIL 导入开销；
- 让 UIA COM 与 RapidOCR ONNX（冷启动 ~700-1100ms）在进程内只初始化一次、跨调用复用；
- 在内存中维护按窗口隔离的 `@c1/@c2...` 控件引用表（活 UIA 控件 + 精确客户区 bbox），
  支持免坐标 Invoke/Select/Toggle 与 Set-of-Mark 标注截图。

协议：
- 启动就绪向原 stdout 写一行：`__CU_READY__{"pid":..., "dpi_mode":...}\n`
- 从 stdin 逐行读 JSON 请求：`{"id": 1, "op": "...", "args": {...}}`
- 执行期间捕获 stdout 中的诊断行（[Click check]/[Activate]/[Guard]/[GrabWindow]/[TIPS]），
  向原 stdout 写单行 JSON 响应：`{"id": 1, "ok": true, "data": {...}, "notes": [...]}\n`
- 收到 op="shutdown" 或 stdin EOF 时立即退出，不留僵尸进程。
"""
import base64
import contextlib
import io
import json
import os
import sys
import time
from collections import OrderedDict
from pathlib import Path

SKILL_DIR = str(Path(__file__).resolve().parent)
if SKILL_DIR not in sys.path:
    sys.path.insert(0, SKILL_DIR)

import ljqCtrl  # noqa: E402

READY_MARKER = "__CU_READY__"
NOTE_PREFIXES = ("[Click check]", "[TIPS]", "[Activate]", "[GrabWindow]", "[Guard]")

# 按 hwnd 保存最近一次 inspect / annotate 生成的 @cN 引用表（最多保留 16 个窗口）
_REFS_BY_HWND: "OrderedDict[int, dict[str, dict]]" = OrderedDict()
_MAX_CACHED_WINDOWS = 16

_uia_mod = None
_uia_attempted = False
_detect_mod = None
_detect_attempted = False


def _get_uia():
    global _uia_mod, _uia_attempted
    if not _uia_attempted:
        _uia_attempted = True
        try:
            import uia
            _uia_mod = uia
        except Exception:
            _uia_mod = None
    return _uia_mod


def _get_detect():
    global _detect_mod, _detect_attempted
    if not _detect_attempted:
        _detect_attempted = True
        try:
            import ui_detect
            _detect_mod = ui_detect
        except Exception:
            _detect_mod = None
    return _detect_mod


def _resolve_info(w):
    s = str(w)
    if s.isdigit():
        h = int(s)
        if not ljqCtrl.win32gui.IsWindow(h):
            raise RuntimeError(f"invalid hwnd: {h}")
        return h, []
    m = ljqCtrl.FindWindowMatches(s)
    if not m:
        raise RuntimeError(f"window not found: {s!r}")
    return int(m[0]["hwnd"]), m


def _matches_payload(m):
    return {
        "window_matches": len(m),
        "window_candidates": [{"hwnd": int(x["hwnd"]), "title": x["title"]} for x in m[:4]],
    }


def _normalize_ref(ref) -> str:
    s = str(ref or "").strip().lower()
    if not s:
        return ""
    if s.startswith("@c"):
        return s
    if s.startswith("c") and s[1:].isdigit():
        return "@" + s
    if s.isdigit():
        return "@c" + s
    return s


def _store_refs(hwnd: int, entries: dict[str, dict]):
    _REFS_BY_HWND[int(hwnd)] = entries
    _REFS_BY_HWND.move_to_end(int(hwnd))
    while len(_REFS_BY_HWND) > _MAX_CACHED_WINDOWS:
        _REFS_BY_HWND.popitem(last=False)


def _lookup_ref(hwnd: int, ref) -> dict:
    key = _normalize_ref(ref)
    table = _REFS_BY_HWND.get(int(hwnd))
    if not table or key not in table:
        raise RuntimeError(
            f"未找到控件引用 {ref!r}（窗口 hwnd={hwnd} 无缓存或引用已过期）："
            "请先调用 computer_inspect 或 computer_screenshot(annotate=true) 获取最新 @cN 引用。"
        )
    return table[key]


def _collect_elements(hwnd: int, mode: str = "auto", query=None, depth: int = 10, interactive_only: bool = True, max_nodes: int = 100, img_for_ocr=None):
    """统一探测窗口元素：UIA 优先，mode='auto' 且 UIA 节点过少时自动降级常驻 RapidOCR。"""
    mode = str(mode or "auto").lower()
    items = []
    refs_map: dict[str, dict] = {}
    source = "none"
    uia_error = None
    ocr_error = None
    cw, ch = ljqCtrl.ClientSize(hwnd)

    if mode in ("auto", "uia"):
        uia = _get_uia()
        if uia is None:
            uia_error = "未安装 uiautomation（可选：pip install uiautomation）"
            if mode == "uia":
                raise RuntimeError(uia_error)
        else:
            try:
                snap, live_ctrls = uia.Snapshot(
                    hwnd,
                    depth=int(depth),
                    query=query,
                    interactive_only=bool(interactive_only),
                    max_nodes=int(max_nodes),
                )
                uia_items = snap.get("items") or []
                for idx, (it, ctrl) in enumerate(zip(uia_items, live_ctrls), start=1):
                    ref = f"@c{idx}"
                    entry = {
                        "ref": ref,
                        "source": "uia",
                        "role": it["role"],
                        "name": it["name"],
                        "value": it.get("value"),
                        "enabled": it.get("enabled", True),
                        "interactive": it.get("interactive", True),
                        "rect": it["rect"],
                        "center": it["center"],
                        "auto_id": it.get("auto_id", ""),
                    }
                    items.append(entry)
                    refs_map[ref] = {**entry, "hwnd": int(hwnd), "ctrl": ctrl}
                if items:
                    source = "uia"
            except Exception as exc:
                uia_error = f"{type(exc).__name__}: {exc}"
                if mode == "uia":
                    raise

    need_ocr = (mode == "ocr") or (mode == "auto" and len(items) < 3)
    if need_ocr:
        ui_detect = _get_detect()
        if ui_detect is None or not ui_detect._ocr_available():
            ocr_error = "未安装 rapidocr-onnxruntime（可选：pip install rapidocr-onnxruntime）"
            if mode == "ocr":
                raise RuntimeError(ocr_error)
        else:
            try:
                shot = img_for_ocr if img_for_ocr is not None else ljqCtrl.GrabWindowBest(hwnd)
                els = ui_detect.detect(shot)
                q = str(query).lower().strip() if query else None
                start_idx = len(items) + 1
                ocr_added = 0
                for el in els:
                    if len(items) >= int(max_nodes):
                        break
                    label = (el.get("label") or "").strip()
                    if q and q not in label.lower() and q not in str(el.get("type", "")).lower():
                        continue
                    x1, y1, x2, y2 = [int(v) for v in el["bbox"]]
                    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
                    ref = f"@c{start_idx + ocr_added}"
                    entry = {
                        "ref": ref,
                        "source": "ocr",
                        "role": "Icon" if el.get("type") == "icon" else "Text",
                        "name": label[:80],
                        "value": None,
                        "enabled": True,
                        "interactive": True,
                        "rect": [x1, y1, x2, y2],
                        "center": [cx, cy],
                        "auto_id": "",
                    }
                    items.append(entry)
                    refs_map[ref] = {**entry, "hwnd": int(hwnd), "ctrl": None}
                    ocr_added += 1
                if ocr_added:
                    source = "uia+ocr" if source == "uia" else "ocr"
            except Exception as exc:
                ocr_error = f"{type(exc).__name__}: {exc}"
                if mode == "ocr":
                    raise

    if refs_map:
        _store_refs(hwnd, refs_map)

    return {
        "source": source,
        "items": items,
        "client_size": [cw, ch],
        "uia_error": uia_error,
        "ocr_error": ocr_error,
    }


def _draw_som_annotations(img, items, offset_x: int, offset_y: int, scale_x: float, scale_y: float):
    """在最终尺寸的截图副本上绘制高对比 Set-of-Mark 编号框（在缩放后绘制，字体清晰锐利）。"""
    from PIL import ImageDraw, ImageFont
    canvas = img.copy()
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("arial.ttf", 12)
    except Exception:
        font = ImageFont.load_default()
    w, h = canvas.size
    for it in items:
        r = it["rect"]
        x1 = int(round((r[0] - offset_x) * scale_x))
        y1 = int(round((r[1] - offset_y) * scale_y))
        x2 = int(round((r[2] - offset_x) * scale_x))
        y2 = int(round((r[3] - offset_y) * scale_y))
        if x2 <= 0 or y2 <= 0 or x1 >= w or y1 >= h:
            continue
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(w - 1, x2), min(h - 1, y2)
        if x2 - x1 < 4 or y2 - y1 < 4:
            continue
        tag = it["ref"].lstrip("@")  # c1, c2...
        color = (220, 38, 38) if it.get("source") == "uia" else (37, 99, 235)
        draw.rectangle([x1, y1, x2, y2], outline=color, width=2)
        tw = max(18, len(tag) * 7 + 6)
        th = 15
        by = max(0, y1 - th) if y1 >= th else y1
        bx = min(max(0, x1), max(0, w - tw))
        draw.rectangle([bx, by, bx + tw, by + th], fill=color)
        draw.text((bx + 3, by + 1), tag, fill=(255, 255, 255), font=font)
    return canvas


def _capture_payload(hwnd: int, args: dict, matches: list):
    """统一的截图 + 裁剪 + 缩放 + 可选标注 + 编码打包，供 screenshot 和 screenshotAfter 复用。"""
    full_img = ljqCtrl.GrabWindowBest(hwnd)
    client_w, client_h = full_img.size
    info = getattr(full_img, "info", {}) or {}
    mode = str(info.get("cu_mode") or "foreground")
    restored = bool(info.get("cu_restored"))
    fg_ok = bool(info.get("cu_fg_ok", True))
    fg_title = str(info.get("cu_fg_title") or "")

    # 可选局部高清裁剪 region=[x, y, w, h]（客户区物理坐标）
    offset_x, offset_y = 0, 0
    region_w, region_h = client_w, client_h
    region_arg = args.get("region")
    work_img = full_img
    if isinstance(region_arg, (list, tuple)) and len(region_arg) == 4:
        rx, ry, rw, rh = [int(round(float(v))) for v in region_arg]
        rx = max(0, min(client_w - 1, rx))
        ry = max(0, min(client_h - 1, ry))
        rw = max(1, min(client_w - rx, rw))
        rh = max(1, min(client_h - ry, rh))
        offset_x, offset_y, region_w, region_h = rx, ry, rw, rh
        work_img = full_img.crop((rx, ry, rx + rw, ry + rh))

    # 默认 maxWidth=1600（传 0 表示 1:1 原图）；局部裁剪未显式传 maxWidth 时默认不缩放保持高清
    raw_max_w = args.get("maxWidth")
    if raw_max_w is None:
        max_w = 0 if region_arg else 1600
    else:
        max_w = int(raw_max_w)

    out_img = work_img
    if max_w >= 200 and max_w < max(work_img.size):
        ratio = max_w / float(max(work_img.size))
        nw = max(1, int(round(work_img.size[0] * ratio)))
        nh = max(1, int(round(work_img.size[1] * ratio)))
        out_img = work_img.resize((nw, nh), getattr(ljqCtrl.Image, "LANCZOS", 1))

    shot_w, shot_h = out_img.size
    scale_x = (shot_w / float(region_w)) if region_w else 1.0
    scale_y = (shot_h / float(region_h)) if region_h else 1.0

    annotated_items = None
    annotate_source = None
    if args.get("annotate"):
        inspected = _collect_elements(
            hwnd,
            mode=str(args.get("annotateMode") or "auto"),
            interactive_only=True,
            max_nodes=80,
            img_for_ocr=full_img,
        )
        # 若指定了 region，只展示落在当前区域内的元素
        visible_items = []
        for it in inspected["items"]:
            r = it["rect"]
            if r[2] > offset_x and r[3] > offset_y and r[0] < offset_x + region_w and r[1] < offset_y + region_h:
                visible_items.append(it)
        if visible_items:
            out_img = _draw_som_annotations(out_img, visible_items, offset_x, offset_y, scale_x, scale_y)
        annotated_items = visible_items
        annotate_source = inspected["source"]

    fmt = str(args.get("format") or "jpeg").lower()
    buf = io.BytesIO()
    if fmt == "png":
        out_img.save(buf, format="PNG", compress_level=1)
        mime_type = "image/png"
    else:
        quality = max(40, min(95, int(args.get("quality") or 85)))
        rgb = out_img if out_img.mode == "RGB" else out_img.convert("RGB")
        rgb.save(buf, format="JPEG", quality=quality)
        mime_type = "image/jpeg"

    raw_bytes = buf.getvalue()
    b64 = base64.b64encode(raw_bytes).decode("ascii")
    ox, oy = ljqCtrl.ClientOrigin(hwnd)

    payload = {
        "ok": True,
        "hwnd": int(hwnd),
        "width": shot_w,
        "height": shot_h,
        "client_width": client_w,
        "client_height": client_h,
        "offset": [offset_x, offset_y],
        "region_size": [region_w, region_h],
        "scale": round(scale_x, 6),
        "scale_x": round(scale_x, 6),
        "scale_y": round(scale_y, 6),
        "mime_type": mime_type,
        "image_bytes": len(raw_bytes),
        "png_bytes": len(raw_bytes),  # 兼容旧字段名
        "b64_bytes": len(b64),
        "origin": [ox, oy],
        "title": ljqCtrl.safe_title(hwnd),
        "mode": mode,
        "restored": restored,
        "fg_ok": fg_ok,
        "fg_title": fg_title,
        "image_b64": b64,
        "png_b64": b64,  # 兼容旧字段名
        **_matches_payload(matches),
    }
    if annotated_items is not None:
        payload["annotated_items"] = annotated_items
        payload["annotate_source"] = annotate_source
    return payload


def _maybe_attach_screenshot(hwnd: int, args: dict, matches: list, report: dict, delay: float = 0.08):
    if not args.get("screenshotAfter"):
        return report
    if delay > 0:
        time.sleep(delay)
    shot_args = {
        "format": args.get("screenshotFormat") or "jpeg",
        "maxWidth": args.get("screenshotMaxWidth") if args.get("screenshotMaxWidth") is not None else 1600,
    }
    try:
        report["after_screenshot"] = _capture_payload(hwnd, shot_args, matches)
    except Exception as exc:
        report["after_screenshot_error"] = f"{type(exc).__name__}: {exc}"
    return report


# ---------------------------------------------------------------- Operations

def op_windows(args: dict):
    rows = ljqCtrl.ListWindows()
    fg = ljqCtrl.Foreground()["hwnd"]
    q = str(args.get("query") or "").lower()
    items = []
    for r in rows:
        if q and q not in r["title"].lower() and q not in r["class"].lower():
            continue
        rect = r["rect"]
        try:
            cw, ch = ljqCtrl.ClientSize(r["hwnd"])
        except Exception:
            cw, ch = 0, 0
        items.append({
            "hwnd": r["hwnd"],
            "title": r["title"],
            "class": r["class"],
            "w": rect[2] - rect[0],
            "h": rect[3] - rect[1],
            "client_w": cw,
            "client_h": ch,
            "minimized": ljqCtrl.IsMinimized(r["hwnd"]),
            "pid": ljqCtrl.WindowPid(r["hwnd"]),
            "foreground": r["hwnd"] == fg,
        })
        if len(items) >= 60:
            break
    return {"ok": True, "windows": items, "total": len(rows)}


def op_inspect(args: dict):
    hwnd, matches = _resolve_info(args["window"])
    # 最小化时先恢复，否则 UIA 矩形与截图都是 0×0
    if ljqCtrl.IsMinimized(hwnd):
        ljqCtrl.Activate(hwnd, verify=False)
    res = _collect_elements(
        hwnd,
        mode=str(args.get("mode") or "auto"),
        query=args.get("query"),
        depth=int(args.get("depth") or 10),
        interactive_only=bool(args.get("interactiveOnly", True)),
        max_nodes=int(args.get("maxNodes") or 100),
    )
    return {
        "ok": True,
        "hwnd": int(hwnd),
        "title": ljqCtrl.safe_title(hwnd),
        **res,
        **_matches_payload(matches),
    }


def op_screenshot(args: dict):
    hwnd, matches = _resolve_info(args["window"])
    return _capture_payload(hwnd, args, matches)


def _resolve_target_point(hwnd: int, ref, x, y, fallback_center: bool = False):
    """解析操作坐标：(ref_entry | None, client_x, client_y)。"""
    if ref is not None and str(ref).strip():
        entry = _lookup_ref(hwnd, ref)
        # 对活 UIA 控件实时刷新 BoundingRectangle（防控件在 inspect 后微移）
        ctrl = entry.get("ctrl")
        if ctrl is not None:
            try:
                rect = ctrl.BoundingRectangle
                if rect.right > rect.left and rect.bottom > rect.top:
                    ox, oy = ljqCtrl.ClientOrigin(hwnd)
                    cx = ((int(rect.left) + int(rect.right)) // 2) - ox
                    cy = ((int(rect.top) + int(rect.bottom)) // 2) - oy
                    return entry, cx, cy
            except Exception:
                pass
        return entry, int(entry["center"][0]), int(entry["center"][1])
    if x is not None and y is not None:
        return None, int(round(float(x))), int(round(float(y)))
    if fallback_center:
        cw, ch = ljqCtrl.ClientSize(hwnd)
        return None, cw // 2, ch // 2
    raise RuntimeError("请提供坐标 (x, y) 或控件引用 ref（如 @c3）")


def op_click(args: dict):
    hwnd, matches = _resolve_info(args["window"])
    title = ljqCtrl.safe_title(hwnd)
    raw_btn = str(args.get("button") or "left").lower()
    is_double = raw_btn == "double"
    btn = "left" if is_double else raw_btn
    modifiers = args.get("modifiers") or None
    fast = bool(args.get("fast", False))

    ref = args.get("ref")
    if ref is not None and str(ref).strip():
        entry, cx, cy = _resolve_target_point(hwnd, ref, None, None)
        ctrl = entry.get("ctrl")
        uia = _get_uia() if ctrl is not None else None
        # UIA 活控件 + 左键单击 + 无修饰键：优先免坐标 Invoke/Select/Toggle
        if ctrl is not None and uia is not None and btn == "left" and not is_double and not modifiers:
            res = uia.ClickControl(ctrl, hwnd=hwnd, button=btn, double=is_double, modifiers=modifiers, fast_check=fast)
            if res.get("mode") == "uia_pattern":
                report = {
                    "ok": True,
                    "mode": "uia_pattern",
                    "pattern": res.get("pattern"),
                    "ref": entry["ref"],
                    "control": res.get("control") or entry["name"],
                    "title": title,
                    "hwnd": int(hwnd),
                    "client": [cx, cy],
                    "client_size": list(ljqCtrl.ClientSize(hwnd)),
                    "verdict": "changed",
                    "hit_ok": True,
                    "fg_ok": True,
                    "fg_title_after": ljqCtrl.Foreground()["title"],
                    "advice": f"已通过 UIA {res.get('pattern')} 触发控件 {entry['ref']}「{entry['name']}」（免坐标直达）。",
                    **_matches_payload(matches),
                }
                return _maybe_attach_screenshot(hwnd, args, matches, report)
            # 坐标回退结果直接复用
            res["title"] = title
            res["hwnd"] = int(hwnd)
            res["ref"] = entry["ref"]
            res["client"] = [cx, cy]
            res["client_size"] = list(ljqCtrl.ClientSize(hwnd))
            res.update(_matches_payload(matches))
            if res.get("ok"):
                _maybe_attach_screenshot(hwnd, args, matches, res)
            return res
        # 非左键/OCR 引用/UIA 不可用：走精准中心点物理点击
        ljqCtrl.Activate(hwnd)
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        report = ljqCtrl.Click(ox + cx, oy + cy, hwnd=hwnd, double=is_double, button=btn, modifiers=modifiers, fast_check=fast)
        report["ref"] = entry["ref"]
        report["control"] = entry["name"]
        report["title"] = title
        report["hwnd"] = int(hwnd)
        report["client"] = [cx, cy]
        report["client_size"] = list(ljqCtrl.ClientSize(hwnd))
        report.update(_matches_payload(matches))
        if report.get("ok"):
            _maybe_attach_screenshot(hwnd, args, matches, report)
        return report

    ljqCtrl.Activate(hwnd)
    ox, oy = ljqCtrl.ClientOrigin(hwnd)
    cx, cy = int(round(float(args["x"]))), int(round(float(args["y"])))
    report = ljqCtrl.Click(ox + cx, oy + cy, hwnd=hwnd, double=is_double, button=btn, modifiers=modifiers, fast_check=fast)
    report["title"] = title
    report["hwnd"] = int(hwnd)
    report["client"] = [cx, cy]
    report["client_size"] = list(ljqCtrl.ClientSize(hwnd))
    report.update(_matches_payload(matches))
    if report.get("ok"):
        _maybe_attach_screenshot(hwnd, args, matches, report)
    return report


def op_type(args: dict):
    hwnd, matches = _resolve_info(args["window"]) if args.get("window") is not None else (None, [])
    clicked_info = None

    # 复合定位：若传了 ref 或 (x, y)，先快速点击聚焦输入框（仍过命中守卫）
    has_ref = args.get("ref") is not None and str(args.get("ref")).strip() != ""
    has_xy = args.get("x") is not None and args.get("y") is not None
    if has_ref or has_xy:
        if hwnd is None:
            raise RuntimeError("指定 ref 或 (x, y) 聚焦输入框时必须同时提供 window")
        ljqCtrl.Activate(hwnd)
        entry, cx, cy = _resolve_target_point(hwnd, args.get("ref"), args.get("x"), args.get("y"))
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        click_res = ljqCtrl.Click(ox + cx, oy + cy, hwnd=hwnd, fast_check=True)
        if not click_res.get("ok"):
            click_res["hwnd"] = int(hwnd)
            click_res["client"] = [cx, cy]
            click_res.update(_matches_payload(matches))
            return click_res
        clicked_info = {"client": [cx, cy], "screen": click_res.get("screen"), "ref": entry["ref"] if entry else None}

    refused = ljqCtrl.ForegroundGuard(hwnd, "输入") if hwnd else None
    if refused:
        return {**refused, "hwnd": int(hwnd), **_matches_payload(matches)}

    if args.get("clear"):
        ljqCtrl.Press("ctrl+a")
        time.sleep(0.02)
        ljqCtrl.Press("backspace")
        time.sleep(0.02)

    method = str(args.get("method") or "auto")
    typed_res = ljqCtrl.type_text(args["text"], method=method, restore_clipboard=True, hwnd=hwnd)

    press_after = args.get("pressAfter")
    if press_after and str(press_after).strip():
        time.sleep(0.03)
        ljqCtrl.Press(str(press_after).strip())

    fg = ljqCtrl.Foreground()
    out_data = {
        "ok": True,
        "typed": typed_res["typed"],
        "method": typed_res["method"],
        "clipboard_restored": typed_res["clipboard_restored"],
        "cleared": bool(args.get("clear")),
        "pressed_after": str(press_after).strip() if press_after and str(press_after).strip() else None,
        "clicked": clicked_info,
        "hwnd": int(hwnd) if hwnd else None,
        "fg_title": fg["title"],
        "title": ljqCtrl.safe_title(hwnd) if hwnd else fg["title"],
        **_matches_payload(matches),
    }
    if hwnd:
        _maybe_attach_screenshot(hwnd, args, matches, out_data, delay=0.1)
    return out_data


def op_press(args: dict):
    hwnd, matches = _resolve_info(args["window"]) if args.get("window") is not None else (None, [])
    refused = ljqCtrl.ForegroundGuard(hwnd, "发送按键") if hwnd else None
    if refused:
        return {**refused, "hwnd": int(hwnd), **_matches_payload(matches)}
    ljqCtrl.Press(args["key"])
    fg = ljqCtrl.Foreground()
    out_data = {
        "ok": True,
        "key": args["key"],
        "hwnd": int(hwnd) if hwnd else None,
        "fg_title": fg["title"],
        "title": ljqCtrl.safe_title(hwnd) if hwnd else fg["title"],
        **_matches_payload(matches),
    }
    if hwnd:
        _maybe_attach_screenshot(hwnd, args, matches, out_data, delay=0.1)
    return out_data


def op_mouse(args: dict):
    hwnd, matches = _resolve_info(args["window"])
    action = str(args.get("action") or "scroll").lower()
    ljqCtrl.Activate(hwnd)
    ox, oy = ljqCtrl.ClientOrigin(hwnd)
    title = ljqCtrl.safe_title(hwnd)

    if action == "scroll":
        _, cx, cy = _resolve_target_point(hwnd, args.get("ref"), args.get("x"), args.get("y"), fallback_center=True)
        direction = str(args.get("direction") or "down").lower()
        amount = max(1, min(30, int(args.get("amount") or 3)))
        horizontal = direction in ("left", "right")
        if direction == "up":
            delta = amount
        elif direction == "down":
            delta = -amount
        elif direction == "right":
            delta = amount
        elif direction == "left":
            delta = -amount
        else:
            raise RuntimeError(f"unsupported scroll direction: {direction!r}")
        res = ljqCtrl.Scroll(ox + cx, oy + cy, delta=delta, horizontal=horizontal, hwnd=hwnd)
        res.update({"action": "scroll", "direction": direction, "amount": amount, "client": [cx, cy], "hwnd": int(hwnd), "title": title, **_matches_payload(matches)})
        if res.get("ok"):
            _maybe_attach_screenshot(hwnd, args, matches, res, delay=0.08)
        return res

    if action == "hover":
        _, cx, cy = _resolve_target_point(hwnd, args.get("ref"), args.get("x"), args.get("y"))
        res = ljqCtrl.Hover(ox + cx, oy + cy, hwnd=hwnd)
        res.update({"action": "hover", "client": [cx, cy], "hwnd": int(hwnd), "title": title, **_matches_payload(matches)})
        if res.get("ok"):
            _maybe_attach_screenshot(hwnd, args, matches, res, delay=0.1)
        return res

    if action == "drag":
        _, fx, fy = _resolve_target_point(hwnd, args.get("ref"), args.get("x"), args.get("y"))
        _, tx, ty = _resolve_target_point(hwnd, args.get("toRef"), args.get("toX"), args.get("toY"))
        res = ljqCtrl.Drag(ox + fx, oy + fy, ox + tx, oy + ty, button=str(args.get("button") or "left"), hwnd=hwnd)
        res.update({"action": "drag", "from_client": [fx, fy], "to_client": [tx, ty], "hwnd": int(hwnd), "title": title, **_matches_payload(matches)})
        if res.get("ok"):
            _maybe_attach_screenshot(hwnd, args, matches, res, delay=0.08)
        return res

    raise RuntimeError(f"unsupported mouse action: {action!r}（支持 scroll / hover / drag）")


OPS = {
    "ping": lambda _args: {"ok": True, "pid": os.getpid(), "dpi_mode": ljqCtrl.DPI_AWARENESS_MODE},
    "windows": op_windows,
    "inspect": op_inspect,
    "screenshot": op_screenshot,
    "click": op_click,
    "type": op_type,
    "press": op_press,
    "mouse": op_mouse,
}


def _extract_notes(captured: str) -> list[str]:
    notes = []
    for line in captured.splitlines():
        trimmed = line.strip()
        if trimmed and any(trimmed.startswith(p) for p in NOTE_PREFIXES):
            notes.append(trimmed)
    return notes


def main():
    real_stdout = sys.stdout
    real_stdout.write(READY_MARKER + json.dumps({"pid": os.getpid(), "dpi_mode": ljqCtrl.DPI_AWARENESS_MODE}, ensure_ascii=False) + "\n")
    real_stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            op = str(req.get("op") or "")
            args = req.get("args") or {}
        except Exception as exc:
            real_stdout.write(json.dumps({"id": req_id, "ok": False, "error": f"bad request: {exc}", "notes": []}, ensure_ascii=False) + "\n")
            real_stdout.flush()
            continue

        if op == "shutdown":
            real_stdout.write(json.dumps({"id": req_id, "ok": True, "data": {"ok": True}, "notes": []}, ensure_ascii=False) + "\n")
            real_stdout.flush()
            break

        handler = OPS.get(op)
        if handler is None:
            real_stdout.write(json.dumps({"id": req_id, "ok": False, "error": f"unknown op: {op!r}", "notes": []}, ensure_ascii=False) + "\n")
            real_stdout.flush()
            continue

        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf):
                data = handler(args)
            notes = _extract_notes(buf.getvalue())
            ok = bool(data.get("ok", True)) if isinstance(data, dict) else True
            err = data.get("error") if isinstance(data, dict) and not ok else None
            resp = {"id": req_id, "ok": ok, "data": data, "error": err, "notes": notes}
        except Exception as exc:
            notes = _extract_notes(buf.getvalue())
            resp = {"id": req_id, "ok": False, "error": f"{type(exc).__name__}: {exc}", "notes": notes}

        real_stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        real_stdout.flush()


if __name__ == "__main__":
    main()
