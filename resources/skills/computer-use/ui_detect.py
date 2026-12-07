#!/usr/bin/env python3
"""
UI元素视觉检测 - 截图 → 控件 bbox + 文本（computer-use skill 资产）

源自 GenericAgent memory/ui_detect.py（MIT, Copyright (c) 2025 lsdefine），
按 PiDesktop 移植改造为双档依赖 + 懒加载常驻友好：
- 必需（开箱可用）：rapidocr-onnxruntime + numpy —— 全图 OCR，返回文本元素
  [{bbox:[x1,y1,x2,y2], type:'text', label, confidence}]
- 可选（增强）：ultralytics + OmniParser-2.0 icon_detect YOLO 权重 ——
  额外检测无文字图标（type:'icon'），权重放 <skill目录>/weights/icon_detect/model.pt

优化要点：
- RapidOCR 懒加载（import 时不再同步加载 3 个 ONNX 模型耗 700-1100ms），常驻 Worker 内只初始化一次。
- 纯 OCR 分支不再多余解码 PIL.Image，RGB 图像免二次 convert 拷贝。
- match 模式支持多词 OCR 标签按阅读顺序合并，不再遇到首词即 break 丢失后半段文字。
- YOLO daemon 每次请求刷新活跃时间戳、端口不可达快速回退本地，不空等 7.5 秒。
"""
from pathlib import Path
from PIL import Image, ImageDraw
import json
import os
import tempfile
import urllib.request
import subprocess
import sys
import time

DEFAULT_MODEL = str(Path(__file__).resolve().parent / "weights" / "icon_detect" / "model.pt")

_ocr = None
_ocr_loaded = False
_YOLO = None
_YOLO_PORT = 31876


def _get_ocr():
    """懒加载并缓存 RapidOCR 实例；在常驻 Worker 进程内只初始化一次。"""
    global _ocr, _ocr_loaded
    if not _ocr_loaded:
        _ocr_loaded = True
        try:
            from rapidocr_onnxruntime import RapidOCR
            _ocr = RapidOCR()
        except ImportError:
            _ocr = None
    return _ocr


def _ocr_available() -> bool:
    return _get_ocr() is not None


def _yolo_available():
    """YOLO 图标检测是否可用（ultralytics + 权重文件都在）。"""
    if not Path(DEFAULT_MODEL).exists():
        return False
    try:
        import ultralytics  # noqa: F401
        return True
    except ImportError:
        return False


def _yolo_local(image_path, conf=0.25):
    global _YOLO
    if _YOLO is None:
        from ultralytics import YOLO
        _YOLO = YOLO(DEFAULT_MODEL)
    res = _YOLO(image_path, conf=conf, verbose=False)
    boxes = []
    for r in res:
        for b in r.boxes:
            x1, y1, x2, y2 = map(int, b.xyxy[0].cpu().numpy())
            boxes.append([x1, y1, x2, y2, float(b.conf[0])])
    return boxes


def _ping_yolo_daemon():
    try:
        return urllib.request.urlopen(f"http://127.0.0.1:{_YOLO_PORT}/ping", timeout=0.08).read() == b"ui_detect_yolo"
    except Exception:
        return False


def _yolo(image_path, conf=0.25):
    """YOLO 检测 → list of [x1,y1,x2,y2,conf]；若进程内已加载则直跑，否则尝试 daemon 并快速回退本地。"""
    if _YOLO is not None:
        return _yolo_local(image_path, conf)
    if not _ping_yolo_daemon():
        kw = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if sys.platform == "win32" else {}
        try:
            subprocess.Popen([sys.executable, __file__, "--yolo-daemon"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)
            for _ in range(8):
                if _ping_yolo_daemon():
                    break
                time.sleep(0.25)
        except Exception:
            return _yolo_local(image_path, conf)
    try:
        data = json.dumps({"path": str(image_path), "conf": conf}).encode("utf-8")
        req = urllib.request.Request(f"http://127.0.0.1:{_YOLO_PORT}/yolo", data=data, headers={"Content-Type": "application/json"})
        return json.loads(urllib.request.urlopen(req, timeout=3).read().decode("utf-8"))["boxes"]
    except Exception:
        return _yolo_local(image_path, conf)


def _as_ndarray(image):
    """统一把输入转成 OCR 能吃的形式，避免 rapidocr 1.3.x 拒绝 PIL.Image。"""
    if isinstance(image, Image.Image):
        try:
            import numpy as np
        except ImportError:
            tmp = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
            image.save(tmp.name)
            tmp.close()
            return tmp.name, tmp.name
        rgb = image if image.mode == "RGB" else image.convert("RGB")
        return np.asarray(rgb), None
    return image, None


def _ocr_full(image):
    """全图 OCR → list of [x1,y1,x2,y2,text,conf]（输入可为 路径/PIL/ndarray/bytes）"""
    ocr = _get_ocr()
    if not ocr:
        return []
    payload, temp_path = _as_ndarray(image)
    try:
        result, _ = ocr(payload)
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
    if not result:
        return []
    out = []
    for bbox, text, conf in result:
        xs = [p[0] for p in bbox]
        ys = [p[1] for p in bbox]
        out.append([int(min(xs)), int(min(ys)), int(max(xs)), int(max(ys)), text, float(conf)])
    return out


def _ocr_crops_batch(img, yolo_boxes):
    """批量 OCR：将所有 YOLO 框 crop 垂直拼接为一张图，一次 OCR，按 y 坐标映射回各 box。"""
    ocr = _get_ocr()
    if not ocr or not yolo_boxes:
        return {}
    crops, offsets = [], []
    max_w, y_cursor = 0, 0
    for idx, (x1, y1, x2, y2, _) in enumerate(yolo_boxes):
        crop = img.crop((x1, y1, x2, y2))
        w, h = crop.size
        max_w = max(max_w, w)
        crops.append(crop)
        offsets.append((y_cursor, x1, y1, idx))
        y_cursor += h
    if max_w == 0:
        return {}
    stitched = Image.new("RGB", (max_w, y_cursor), (255, 255, 255))
    for i, crop in enumerate(crops):
        stitched.paste(crop, (0, offsets[i][0]))
    result, _ = ocr(_as_ndarray(stitched)[0])
    if not result:
        return {}
    labels = {}
    for bbox, text, _ in result:
        cy = sum(p[1] for p in bbox) / len(bbox)
        for y_off, ox1, oy1, idx in offsets:
            h = yolo_boxes[idx][3] - yolo_boxes[idx][1]
            if y_off <= cy < y_off + h:
                old = labels.get(idx)
                labels[idx] = (old + " " + text) if old else text
                break
    return labels


def _coverage(container, inner):
    """inner 被 container 覆盖的面积占比（用于判断 OCR 词块是否落在该图标框内）。"""
    x1, y1 = max(container[0], inner[0]), max(container[1], inner[1])
    x2, y2 = min(container[2], inner[2]), min(container[3], inner[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    area_b = (inner[2] - inner[0]) * (inner[3] - inner[1])
    return inter / area_b if area_b > 0 else 0.0


_iou = _coverage


def detect(image_path, mode="match", conf=0.25, iou_thresh=0.5):
    """统一检测入口，返回元素列表:
    [{'bbox':[x1,y1,x2,y2], 'type':'icon'|'text', 'label':str|None, 'confidence':float}]
    """
    if _get_ocr() is None:
        raise RuntimeError("缺少依赖: pip install rapidocr-onnxruntime")
    payload, temp_path = _as_ndarray(image_path)
    yolo_temp = None
    try:
        if _yolo_available() and not isinstance(payload, (str, Path, bytes)):
            yolo_temp = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
            yolo_temp.close()
            yolo_temp = yolo_temp.name
            Image.fromarray(payload).save(yolo_temp)
        return _detect_impl(payload, yolo_path=yolo_temp or payload, mode=mode, conf=conf, iou_thresh=iou_thresh)
    finally:
        for path in (temp_path, yolo_temp if isinstance(yolo_temp, str) else None):
            if path:
                try:
                    os.unlink(path)
                except OSError:
                    pass


def _detect_impl(image_path, yolo_path=None, mode="match", conf=0.25, iou_thresh=0.5):
    """detect() 的实现体。纯 OCR 分支不额外解码 PIL Image。"""
    yolo_on = _yolo_available()
    elements = []

    if not yolo_on:
        for ox1, oy1, ox2, oy2, text, oc in _ocr_full(image_path):
            elements.append({"bbox": [ox1, oy1, ox2, oy2], "type": "text", "label": text, "confidence": oc})
        return elements

    yolo_path = yolo_path if yolo_path is not None else image_path
    yolo_boxes = _yolo(yolo_path, conf)

    if mode == "crop":
        img = Image.open(image_path) if not hasattr(image_path, "shape") else Image.fromarray(image_path)
        labels_map = _ocr_crops_batch(img, yolo_boxes)
        for idx, (x1, y1, x2, y2, c) in enumerate(yolo_boxes):
            elements.append({"bbox": [x1, y1, x2, y2], "type": "icon", "label": labels_map.get(idx), "confidence": c})
        for ox1, oy1, ox2, oy2, text, oc in _ocr_full(image_path):
            covered = any(_coverage([x1, y1, x2, y2], [ox1, oy1, ox2, oy2]) > iou_thresh for x1, y1, x2, y2, _ in yolo_boxes)
            if not covered:
                elements.append({"bbox": [ox1, oy1, ox2, oy2], "type": "text", "label": text, "confidence": oc})
    else:
        ocr_items = _ocr_full(image_path)
        matched_ocr = set()
        for x1, y1, x2, y2, c in yolo_boxes:
            hits = []
            for i, (ox1, oy1, ox2, oy2, text, oc) in enumerate(ocr_items):
                if _coverage([x1, y1, x2, y2], [ox1, oy1, ox2, oy2]) > iou_thresh:
                    hits.append((oy1, ox1, text))
                    matched_ocr.add(i)
            hits.sort()
            label = " ".join(t for _, _, t in hits) if hits else None
            elements.append({"bbox": [x1, y1, x2, y2], "type": "icon", "label": label, "confidence": c})
        for i, (ox1, oy1, ox2, oy2, text, oc) in enumerate(ocr_items):
            if i not in matched_ocr:
                elements.append({"bbox": [ox1, oy1, ox2, oy2], "type": "text", "label": text, "confidence": oc})
    return elements


def visualize_for_debug(image_path, elements, output_path=None):
    """调试可视化（用户要求时才用）。"""
    from PIL import ImageFont
    img = Image.open(image_path) if not isinstance(image_path, Image.Image) else image_path.copy()
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("msyh.ttc", 14)
    except Exception:
        font = ImageFont.load_default()
    for el in elements:
        x1, y1, x2, y2 = el["bbox"]
        color = "red" if el["type"] == "icon" else "blue"
        draw.rectangle([x1, y1, x2, y2], outline=color, width=2)
        tag = el.get("label") or f"{el['confidence']:.2f}"
        draw.text((x1, max(0, y1 - 16)), tag[:15], fill=color, font=font)
    if output_path:
        img.save(output_path)
    return img


def _serve_yolo_daemon():
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class H(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.server.last = time.time()
            if self.path == "/ping":
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ui_detect_yolo")
            else:
                self.send_response(404)
                self.end_headers()

        def do_POST(self):
            self.server.last = time.time()
            try:
                d = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                body = json.dumps({"boxes": _yolo_local(d["path"], d.get("conf", 0.25))}).encode("utf-8")
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:
                body = json.dumps({"error": repr(e)}).encode("utf-8")
                self.send_response(500)
                self.end_headers()
                self.wfile.write(body)

    s = HTTPServer(("127.0.0.1", _YOLO_PORT), H)
    s.timeout = 60
    s.last = time.time()
    while time.time() - s.last < 3600:
        s.handle_request()


if __name__ == "__main__":
    if "--yolo-daemon" in sys.argv:
        _serve_yolo_daemon()
        sys.exit(0)
    import argparse
    ap = argparse.ArgumentParser(description="截图 UI 元素检测（OCR 必需 / YOLO 可选）")
    ap.add_argument("image", help="截图文件路径")
    ap.add_argument("--json", action="store_true", help="JSON 输出")
    ap.add_argument("--mode", choices=["match", "crop"], default="match")
    ap.add_argument("--visualize", metavar="OUT", help="输出标注图")
    a = ap.parse_args()
    els = detect(a.image, mode=a.mode)
    if a.visualize:
        visualize_for_debug(a.image, els, a.visualize)
    if a.json:
        print(json.dumps({"count": len(els), "yolo": _yolo_available(), "elements": els}, ensure_ascii=False, indent=1))
    else:
        print(f"检测到 {len(els)} 个元素（YOLO: {'on' if _yolo_available() else 'off（仅文本）'}）")
        for el in els[:20]:
            x1, y1, x2, y2 = el["bbox"]
            print(f"  [{el['type']}] ({x1},{y1})-({x2},{y2}) {el['label'] or ''}")
