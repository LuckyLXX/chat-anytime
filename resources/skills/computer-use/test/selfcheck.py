#!/usr/bin/env python3
"""computer-use skill 自检（回归/复现脚本）

用途：把「截图/点击/Unicode输入/滚轮/常驻Worker/UIA/OCR 到底可不可靠」变成随时可跑、
有明确 PASS/FAIL 的实机检查。

设计纪律（重要）：
- **只碰自己造的窗口**：全部用例都在独立子进程的 Tk 窗口上跑，绝不操作第三方应用窗口。
- **跑完就收拾**：结束子进程并把前台恢复成运行前的窗口。
- **分档可跑**：--printwindow / --bg / --click / --guard / --find / --screenshot /
  --unicode / --mouse / --worker / --ocr / --uia / --all。
- 输出 `[PASS]/[FAIL]` 行 + 末尾 JSON 摘要；有 FAIL 时退出码为 1。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_DIR))

import ctypes  # noqa: E402
import win32gui  # noqa: E402
import win32ui  # noqa: E402

import ljqCtrl  # noqa: E402
from PIL import Image  # noqa: E402

RESULTS: list[dict] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    RESULTS.append({"check": name, "ok": bool(ok), "detail": detail})
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""))
    print()
    return bool(ok)


CHILD_SCRIPT = r"""
import sys
import tkinter as tk

events_path = sys.argv[1]


def log(evt):
    try:
        with open(events_path, "a", encoding="utf-8") as fh:
            fh.write(evt + "\n")
    except Exception:
        pass


root = tk.Tk()
root.title("PI-CU-SELFCHECK")
root.geometry("560x360+160+160")
root.configure(bg="#202020")

panel = tk.Frame(root, bg="#2d2d2d", width=500, height=90)
panel.place(x=30, y=240)
tk.Label(root, text="selfcheck确定取消", bg="#202020", fg="#e6e6e6").place(x=30, y=180)

entry_var = tk.StringVar()
entry = tk.Entry(root, textvariable=entry_var, width=28)
entry.place(x=180, y=42)
entry.bind("<Return>", lambda _e: log("ENTRY:" + entry_var.get()))


def mark():
    panel.configure(bg="#27ae60")
    log("click")


btn = tk.Button(root, text="点我", width=10, height=2, command=mark)
btn.place(x=30, y=30)
btn.bind("<Button-3>", lambda _e: log("rclick"))

root.bind("<MouseWheel>", lambda e: log(f"wheel:{e.delta}"))

cover = tk.Toplevel(root)
cover.title("PI-CU-COVER")
cover.geometry("480x300+200+200")
cover.configure(bg="#c02020")
cover.withdraw()

extra = tk.Toplevel(root)
extra.title("PI-CU-SELFCHECK - 2")
extra.geometry("300x200+800+200")
extra.withdraw()

root.update()
import ctypes
h = int(ctypes.windll.user32.GetAncestor(int(root.winfo_id()), 2) or root.winfo_id())
print("HWND", h, flush=True)
root.mainloop()
"""


class WindowChild:
    """独立进程里的被测 Tk 窗口，避免同进程 Tk mainloop 与 PrintWindow 死锁。"""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="cu-selfcheck-")
        self.events_path = os.path.join(self.dir, "events.txt")
        self.proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", "-c", CHILD_SCRIPT, self.events_path],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8"
        )
        self.hwnd = 0
        deadline = time.time() + 20
        while time.time() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                break
            if line.startswith("HWND "):
                self.hwnd = int(line.split()[1])
                break
        if not self.hwnd:
            try:
                self.proc.kill()
                self.proc.wait(timeout=5)
            except Exception:
                pass
            shutil.rmtree(self.dir, ignore_errors=True)
            raise RuntimeError("自建窗口进程启动失败（拿不到 HWND）")
        self.cover_hwnd = win32gui.FindWindow(None, "PI-CU-COVER")
        self.extra_hwnd = win32gui.FindWindow(None, "PI-CU-SELFCHECK - 2")
        ljqCtrl.Activate(self.hwnd)
        time.sleep(0.25)

    def read_events(self) -> list[str]:
        try:
            with open(self.events_path, encoding="utf-8") as fh:
                return [line.strip() for line in fh if line.strip()]
        except Exception:
            return []

    def wait_event(self, prefix: str, wait: float = 1.5) -> str | None:
        deadline = time.time() + wait
        while True:
            for line in self.read_events():
                if line.startswith(prefix):
                    return line
            if time.time() >= deadline:
                return None
            time.sleep(0.04)

    def click_count(self, wait: float = 1.5) -> int:
        deadline = time.time() + wait
        while True:
            n = sum(1 for line in self.read_events() if line == "click")
            if n or time.time() >= deadline:
                return n
            time.sleep(0.05)

    def panel_hit(self, wait: float = 1.5) -> bool:
        deadline = time.time() + wait
        while True:
            try:
                img = ljqCtrl.GrabWindowBg(self.hwnd).convert("RGB")
                px = img.getpixel((280, 280))
                if abs(px[0] - 39) + abs(px[1] - 174) + abs(px[2] - 96) < 40:
                    return True
            except Exception:
                pass
            if time.time() >= deadline:
                return False
            time.sleep(0.05)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        try:
            self.proc.kill()
            self.proc.wait(timeout=5)
        except Exception:
            pass
        shutil.rmtree(self.dir, ignore_errors=True)


def with_harness(plan) -> dict:
    prev_fg = win32gui.GetForegroundWindow()
    try:
        h = WindowChild()
    except Exception as exc:
        return {"error": repr(exc)}
    try:
        try:
            result = plan(h) or {}
        except Exception as exc:
            result = {"error": repr(exc)}
        result["clicks"] = h.click_count(wait=0.3)
        result["panel_hit"] = h.panel_hit(wait=0.3)
        return result
    finally:
        h.__exit__()
        time.sleep(0.15)
        if prev_fg:
            ljqCtrl.Activate(prev_fg, verify=False)


def _bgrx(info, bits):
    return Image.frombuffer("RGB", (info["bmWidth"], info["bmHeight"]), bits, "raw", "BGRX", 0, 1).copy()


def check_printwindow() -> None:
    def plan(h):
        hwnd = h.hwnd
        w, hh = ljqCtrl.ClientSize(hwnd)

        def raw(flags):
            hdc = win32gui.GetWindowDC(hwnd)
            src = win32ui.CreateDCFromHandle(hdc)
            mem = src.CreateCompatibleDC()
            bmp = win32ui.CreateBitmap()
            bmp.CreateCompatibleBitmap(src, w, hh)
            old = mem.SelectObject(bmp)
            try:
                ok = bool(ctypes.windll.user32.PrintWindow(hwnd, mem.GetSafeHdc(), flags))
                info, bits = bmp.GetInfo(), bmp.GetBitmapBits(True)
                return ok, _bgrx(info, bits)
            finally:
                mem.SelectObject(old)
                win32gui.DeleteObject(bmp.GetHandle())
                mem.DeleteDC()
                src.DeleteDC()
                win32gui.ReleaseDC(hwnd, hdc)

        def unique_gray(im):
            return sum(1 for c in im.convert("L").histogram() if c > 0)

        ok1, img1 = raw(ljqCtrl.PW_CLIENTONLY)
        ok3, img3 = raw(ljqCtrl.PW_CLIENTONLY | ljqCtrl.PW_RENDERFULLCONTENT)
        uniq3 = unique_gray(img3)
        uniq1 = unique_gray(img1)
        bg = ljqCtrl.GrabWindowBg(hwnd)
        return {
            "flags1_return": ok1, "flags1_unique": uniq1, "flags1_black": uniq1 <= 1,
            "flags3_return": ok3, "flags3_unique": uniq3,
            "grabwindowbg_size": list(bg.size), "grabwindowbg_unique": unique_gray(bg),
            "grabwindowbg_cu_bg": bool(bg.info.get("cu_bg")),
        }

    r = with_harness(plan)
    if r.get("error"):
        check("printwindow: 自检流程异常", False, r["error"])
        return
    check("printwindow: flags=3 拿到真实内容（唯一灰度值 > 20）", r["flags3_unique"] > 20, f"unique={r['flags3_unique']}")
    check("printwindow: GrabWindowBg 默认用 flags=3（内容非全黑）", r["grabwindowbg_unique"] > 20, f"unique={r['grabwindowbg_unique']}")
    check("printwindow: 环境指纹（记录 flags=1 是否全黑）", True, f"flags=1 unique={r['flags1_unique']} black={r['flags1_black']}")


def check_click() -> None:
    def plan(h):
        hwnd = h.hwnd
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        t0 = time.monotonic()
        r_button = ljqCtrl.Click(ox + 30 + 45, oy + 30 + 22, hwnd=hwnd)
        button_ms = (time.monotonic() - t0) * 1000
        r_static = ljqCtrl.Click(ox + 500, oy + 150, hwnd=hwnd)
        r_refused = ljqCtrl.Click(ox + 45, oy + 62, hwnd=win32gui.FindWindow(None, "Program Manager") or 0)
        r_out = ljqCtrl.Click(ox - 60, oy + 100, hwnd=hwnd, guard=False)
        return {
            "button": {k: r_button[k] for k in ("verdict", "hit_ok", "client_changed", "client_diff_ratio", "client_change_source", "roi_changed", "fg_ok")},
            "button_ms": round(button_ms),
            "static": {k: r_static[k] for k in ("verdict", "hit_ok", "client_changed", "client_diff_ratio")},
            "refused": {k: r_refused[k] for k in ("ok", "verdict", "hit_ok", "hit_title", "advice")},
            "titlebar": {k: r_out[k] for k in ("verdict", "hit_ok", "in_client")},
        }

    r = with_harness(plan)
    if r.get("error"):
        check("click: 自检流程异常", False, r["error"])
        return
    b, s, f, t = r["button"], r["static"], r["refused"], r["titlebar"]
    check("click: 点真实按钮 → 命中目标窗口", b["hit_ok"] is True, json.dumps(b, ensure_ascii=False))
    check("click: 点真实按钮 → 检测到界面变化（changed）", b["verdict"] == "changed" and b["client_changed"] is True, json.dumps({**b, "click_ms": r["button_ms"]}, ensure_ascii=False))
    check("click: 变化结论标明来源（screen / printwindow）", b.get("client_change_source") in ("screen", "printwindow"), json.dumps(b, ensure_ascii=False))
    check("click: 按钮回调真的被触发", r.get("panel_hit") is True and r.get("clicks", 0) >= 1, f"clicks={r.get('clicks')} panel_hit={r.get('panel_hit')}")
    check("click: 点静态区域 → warn_static（无变化≠点歪，不判失败）", s["verdict"] == "warn_static" and s["client_changed"] is False, json.dumps(s, ensure_ascii=False))
    check("click: 坐标上坐着别的窗口 → 拒绝点击", f["verdict"] == "refused_hit" and f["ok"] is False, json.dumps(f, ensure_ascii=False))
    check("click: 拒绝时带上实际命中窗口", bool(f["hit_title"]), json.dumps(f, ensure_ascii=False))
    check("click: 客户区外的点标出 in_client=False", t["in_client"] is False, json.dumps(t, ensure_ascii=False))


def check_screenshot() -> None:
    def plan(h):
        hwnd = h.hwnd
        img = ljqCtrl.GrabWindow(hwnd)
        centre = img.convert("RGB").getpixel((img.size[0] // 2, 280))
        return {
            "size": list(img.size), "client": list(ljqCtrl.ClientSize(hwnd)),
            "cu_fg_ok": bool(img.info.get("cu_fg_ok")), "cu_title": img.info.get("cu_title"),
            "panel_pixel": list(centre), "panel_expected": [45, 45, 45],
        }

    r = with_harness(plan)
    if r.get("error"):
        check("screenshot: 自检流程异常", False, r["error"])
        return
    check("screenshot: 截图尺寸 == 客户区尺寸", r["size"] == r["client"], f"{r['size']} vs {r['client']}")
    check("screenshot: cu_fg_ok=True 且标题对得上", r["cu_fg_ok"] is True and r["cu_title"] == "PI-CU-SELFCHECK", json.dumps(r, ensure_ascii=False))
    ok_pixel = all(abs(a - b) <= 6 for a, b in zip(r["panel_pixel"], r["panel_expected"]))
    check("screenshot: 底部面板像素 == 自建窗口面板颜色", ok_pixel, f"got {r['panel_pixel']} expect ~{r['panel_expected']}")


def check_bg() -> None:
    def plan(h):
        hwnd = h.hwnd
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        point = (ox + 280, oy + 120)
        normal = ljqCtrl.GrabWindowBest(hwnd)
        win32gui.SetWindowPos(h.cover_hwnd, -1, 200, 200, 480, 300, 0)
        win32gui.ShowWindow(h.cover_hwnd, 5)
        time.sleep(0.3)
        hit_cover = ljqCtrl.WindowAt(*point) == h.cover_hwnd
        covered = ljqCtrl.GrabWindowBest(hwnd)
        covered_px = covered.convert("RGB").getpixel((280, 120))
        screen_px = ljqCtrl.ScreenCapAt(point[0], point[1], r=8).convert("RGB").getpixel((8, 8))
        win32gui.ShowWindow(h.cover_hwnd, 0)
        win32gui.ShowWindow(hwnd, 6)
        time.sleep(0.3)
        minimized = ljqCtrl.IsMinimized(hwnd)
        restored = ljqCtrl.GrabWindowBest(hwnd)
        return {
            "normal_mode": normal.info.get("cu_mode"),
            "normal_size": list(normal.size),
            "client_size": list(ljqCtrl.ClientSize(hwnd)),
            "hit_cover": hit_cover,
            "covered_mode": covered.info.get("cu_mode"),
            "covered_px": list(covered_px),
            "screen_px": list(screen_px),
            "cover_rgb": [192, 32, 32],
            "minimized_was_true": minimized,
            "restored_mode": restored.info.get("cu_mode"),
            "restored_flag": bool(restored.info.get("cu_restored")),
            "restored_size": list(restored.size),
            "still_minimized": ljqCtrl.IsMinimized(hwnd),
        }

    r = with_harness(plan)
    if r.get("error"):
        check("bg: 自检流程异常", False, r["error"])
        return
    check("bg: GrabWindowBest 默认走后台渲染", r["normal_mode"] == "background" and r["normal_size"] == r["client_size"], json.dumps(r, ensure_ascii=False))
    check("bg: 遮挡窗口盖在目标上（对照）", r["hit_cover"] is True, json.dumps(r, ensure_ascii=False))
    check("bg: 被遮挡时截到的仍是目标窗口内容", r["covered_mode"] == "background" and r["covered_px"] != r["cover_rgb"], f"bg={r['covered_px']} cover={r['cover_rgb']}")
    check("bg: 同一时刻屏幕读数是遮挡物", r["screen_px"] == r["cover_rgb"], f"screen={r['screen_px']} cover={r['cover_rgb']}")
    check("bg: 最小化窗口先恢复再截", r["minimized_was_true"] and r["restored_flag"] and r["restored_mode"] == "background" and r["restored_size"] == r["client_size"] and not r["still_minimized"], json.dumps({k: r[k] for k in ("minimized_was_true", "restored_mode", "restored_flag", "restored_size", "still_minimized")}, ensure_ascii=False))


def check_guard() -> None:
    def plan(h):
        real_activate, real_foreground = ljqCtrl.Activate, ljqCtrl.Foreground
        try:
            ljqCtrl.Activate = lambda _hwnd, verify=True: False
            ljqCtrl.Foreground = lambda: {"hwnd": 999999, "title": "别的窗口", "class": "Other"}
            refused = ljqCtrl.ForegroundGuard(h.hwnd, "输入")
        finally:
            ljqCtrl.Activate, ljqCtrl.Foreground = real_activate, real_foreground
        ok_guard = ljqCtrl.ForegroundGuard(h.hwnd, "输入")
        return {
            "refused": None if refused is None else {
                "ok": refused.get("ok"), "verdict": refused.get("verdict"),
                "has_error": bool(refused.get("error")), "fg_title": refused.get("fg_title"),
            },
            "ok_guard": ok_guard,
            "clipboard_text_ok": isinstance(ljqCtrl.TryGetClipboardText(""), str),
        }

    r = with_harness(plan)
    if r.get("error"):
        check("guard: 自检流程异常", False, r["error"])
        return
    refused = r.get("refused") or {}
    check("guard: 切不到前台 → 返回 refused_foreground 且带 error", refused.get("verdict") == "refused_foreground" and refused.get("ok") is False and refused.get("has_error") is True, json.dumps(refused, ensure_ascii=False))
    check("guard: 拒绝报告带上实际前台窗口", refused.get("fg_title") == "别的窗口", json.dumps(refused, ensure_ascii=False))
    check("guard: 切到前台时放行", r.get("ok_guard") is None, repr(r.get("ok_guard")))
    check("guard: TryGetClipboardText 读取不抛异常", r.get("clipboard_text_ok") is True, "")


def check_find() -> None:
    def plan(h):
        win32gui.ShowWindow(h.extra_hwnd, 5)
        time.sleep(0.25)
        rows = ljqCtrl.FindWindowMatches("PI-CU-SELFCHECK")
        picked = ljqCtrl.FindWindow("PI-CU-SELFCHECK")
        exact_only = ljqCtrl.FindWindow("PI-CU-SELFCHECK", exact=True)
        win32gui.ShowWindow(h.extra_hwnd, 0)
        return {
            "matches": [{"title": r["title"], "exact": r["exact"], "hwnd": r["hwnd"]} for r in rows],
            "picked": picked, "exact_only": exact_only, "own_hwnd": h.hwnd,
        }

    r = with_harness(plan)
    if r.get("error"):
        check("find: 自检流程异常", False, r["error"])
        return
    matches = r["matches"]
    check("find: 子串命中多个窗口时把候选报出来", len(matches) >= 2, json.dumps(matches, ensure_ascii=False))
    check("find: 精确同名排在前面", bool(matches) and matches[0]["exact"] is True and matches[0]["hwnd"] == r["own_hwnd"], json.dumps(matches, ensure_ascii=False))
    check("find: FindWindow 选中精确同名窗口", r["picked"] == r["own_hwnd"] and r["exact_only"] == r["own_hwnd"], f"picked={r['picked']} own={r['own_hwnd']}")


def check_unicode() -> None:
    """验证 SendInput(KEYEVENTF_UNICODE) 中英文直输 + 不污染剪贴板 + Activate 短路速度。"""
    def plan(h):
        hwnd = h.hwnd
        t0 = time.monotonic()
        ljqCtrl.Activate(hwnd)
        shortcut_ms = (time.monotonic() - t0) * 1000
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        # 写入哨兵文本进剪贴板，确认 unicode 输入后剪贴板分毫未动
        sentinel = "CU-CLIP-SENTINEL-2026"
        prev_clip = ljqCtrl.TryGetClipboardText()
        ljqCtrl.SetClipboardText(sentinel)
        try:
            ljqCtrl.Click(ox + 260, oy + 52, hwnd=hwnd, fast_check=True)
            t1 = time.monotonic()
            res = ljqCtrl.type_text("你好PiDesktop123", method="auto", hwnd=hwnd)
            type_ms = (time.monotonic() - t1) * 1000
            ljqCtrl.Press("enter")
            entry_evt = h.wait_event("ENTRY:", wait=1.5)
            clip_after = ljqCtrl.TryGetClipboardText()
        finally:
            if prev_clip is not None:
                try:
                    ljqCtrl.SetClipboardText(prev_clip)
                except Exception:
                    pass
        return {
            "shortcut_ms": round(shortcut_ms, 1),
            "type_ms": round(type_ms, 1),
            "method": res["method"],
            "entry_evt": entry_evt,
            "clip_intact": clip_after == sentinel,
        }

    r = with_harness(plan)
    if r.get("error"):
        check("unicode: 自检流程异常", False, r["error"])
        return
    check("unicode: 已在前台时 Activate 零耗时短路 (<30ms)", r["shortcut_ms"] < 30, f"{r['shortcut_ms']}ms")
    check("unicode: 短单行文本自动走 unicode 且快速完成 (<250ms)", r["method"] == "unicode" and r["type_ms"] < 250, f"method={r['method']} {r['type_ms']}ms")
    check("unicode: 中英文完整进入输入框并触发 Enter", r.get("entry_evt") == "ENTRY:你好PiDesktop123", repr(r.get("entry_evt")))
    check("unicode: 剪贴板零污染", r.get("clip_intact") is True, "")


def check_mouse() -> None:
    """验证右键点击与鼠标滚轮事件。"""
    def plan(h):
        hwnd = h.hwnd
        ox, oy = ljqCtrl.ClientOrigin(hwnd)
        ljqCtrl.Click(ox + 30 + 45, oy + 30 + 22, hwnd=hwnd, button="right", fast_check=True)
        rclick = h.wait_event("rclick", wait=1.0)
        ljqCtrl.Scroll(ox + 280, oy + 180, delta=-3, hwnd=hwnd)
        wheel = h.wait_event("wheel:", wait=1.0)
        return {"rclick": rclick, "wheel": wheel}

    r = with_harness(plan)
    if r.get("error"):
        check("mouse: 自检流程异常", False, r["error"])
        return
    check("mouse: 右键点击命中按钮", r.get("rclick") == "rclick", repr(r.get("rclick")))
    check("mouse: 滚轮事件送达目标窗口", bool(r.get("wheel")) and "-" in str(r.get("wheel")), repr(r.get("wheel")))


def check_worker() -> None:
    """验证常驻 cu_worker.py：就绪协议、热 RPC 延迟、JPEG 截图、region 裁剪与复合 type。"""
    def plan(h):
        proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", "-u", str(SKILL_DIR / "cu_worker.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8"
        )
        try:
            ready = proc.stdout.readline().strip()

            def rpc(op, args, rid):
                t0 = time.monotonic()
                proc.stdin.write(json.dumps({"id": rid, "op": op, "args": args}, ensure_ascii=False) + "\n")
                proc.stdin.flush()
                line = proc.stdout.readline()
                dt = (time.monotonic() - t0) * 1000
                return json.loads(line), round(dt, 1)

            r_ping, ping_ms = rpc("ping", {}, 1)
            r_shot, shot_ms = rpc("screenshot", {"window": h.hwnd, "format": "jpeg", "region": [20, 20, 140, 80]}, 2)
            r_type, type_ms = rpc("type", {"window": h.hwnd, "x": 260, "y": 52, "text": "WorkerOK", "clear": True, "pressAfter": "enter", "screenshotAfter": True}, 3)
            evt = h.wait_event("ENTRY:", wait=1.5)
            rpc("shutdown", {}, 99)
            proc.wait(timeout=5)
            return {
                "ready": ready.startswith("__CU_READY__"),
                "ping_ok": r_ping.get("ok"),
                "ping_ms": ping_ms,
                "shot_ok": r_shot.get("ok"),
                "shot_ms": shot_ms,
                "shot_mime": (r_shot.get("data") or {}).get("mime_type"),
                "shot_size": [(r_shot.get("data") or {}).get("width"), (r_shot.get("data") or {}).get("height")],
                "type_ok": r_type.get("ok"),
                "type_ms": type_ms,
                "has_after_shot": bool((r_type.get("data") or {}).get("after_screenshot")),
                "evt": evt,
            }
        finally:
            if proc.poll() is None:
                proc.kill()

    r = with_harness(plan)
    if r.get("error"):
        check("worker: 自检流程异常", False, r["error"])
        return
    check("worker: 常驻进程就绪且热 ping < 20ms", r["ready"] and r["ping_ok"] and r["ping_ms"] < 20, f"ping={r['ping_ms']}ms")
    check("worker: 局部 region JPEG 截图准确", r["shot_ok"] and r["shot_mime"] == "image/jpeg" and r["shot_size"] == [140, 80], f"size={r['shot_size']} {r['shot_ms']}ms")
    check("worker: 复合 type(x,y+clear+enter+screenshotAfter) 一步完成", r["type_ok"] and r["has_after_shot"] and r["evt"] == "ENTRY:WorkerOK", f"evt={r['evt']} {r['type_ms']}ms")


def check_ocr() -> None:
    try:
        from ui_detect import detect, _yolo_available
    except Exception as exc:
        check("ocr: ui_detect 可导入", False, repr(exc))
        return
    import glob

    def plan(h):
        img = ljqCtrl.GrabWindowBest(h.hwnd)
        pattern = os.path.join(tempfile.gettempdir(), "tmp*.png")
        before = len(glob.glob(pattern))
        labels_pil = [e["label"] for e in detect(img) if e.get("label")]
        labels_nd = [e["label"] for e in detect(__import__("numpy").asarray(img)) if e.get("label")]
        after = len(glob.glob(pattern))
        return {"pil_labels": labels_pil, "nd_labels": labels_nd, "temp_before": before, "temp_after": after, "yolo": _yolo_available()}

    r = with_harness(plan)
    if r.get("error"):
        check("ocr: 自检流程异常", False, r["error"])
        return
    check("ocr: PIL 直传可用", bool(r["pil_labels"]), json.dumps(r, ensure_ascii=False))
    check("ocr: ndarray 入参与 PIL 结果一致", r["pil_labels"] == r["nd_labels"], json.dumps(r, ensure_ascii=False))
    check("ocr: 不泄漏临时文件", r["temp_after"] <= r["temp_before"], f"{r['temp_before']} -> {r['temp_after']}")


def check_uia() -> None:
    try:
        import uia
    except Exception as exc:
        check("uia: uia.py 可导入（需要 pip install uiautomation）", False, repr(exc))
        return

    def plan(h):
        ctypes.windll.ole32.CoInitialize(None)
        try:
            rows = uia.Tree(h.hwnd, depth=4)
            snap, _ = uia.Snapshot(h.hwnd, depth=4)
            return {"nodes": len(rows), "snap_nodes": len(snap.get("items") or []), "roles": sorted({r["role"] for r in rows})[:8]}
        finally:
            ctypes.windll.ole32.CoUninitialize()

    r = with_harness(plan)
    if r.get("error"):
        check("uia: 自检流程异常", False, r["error"])
        return
    check("uia: 控件树与 Snapshot 可枚举（≥1 节点）", r["nodes"] >= 1, json.dumps(r, ensure_ascii=False))


CHECKS = {
    "printwindow": check_printwindow,
    "bg": check_bg,
    "click": check_click,
    "guard": check_guard,
    "find": check_find,
    "screenshot": check_screenshot,
    "unicode": check_unicode,
    "mouse": check_mouse,
    "worker": check_worker,
    "ocr": check_ocr,
    "uia": check_uia,
}


def main() -> int:
    ap = argparse.ArgumentParser(description="computer-use skill 自检（自造窗口，不碰别人的窗口）")
    ap.add_argument("--all", action="store_true", help="跑全部用例")
    for name in CHECKS:
        ap.add_argument(f"--{name}", action="store_true", help=f"只跑 {name} 用例")
    ap.add_argument("--json", metavar="OUT", help="把摘要写到文件")
    a = ap.parse_args()
    selected = [name for name in CHECKS if getattr(a, name.replace("-", "_"), False)]
    if a.all or not selected:
        selected = list(CHECKS)
    if ljqCtrl.ImageGrab is None:
        print("缺少依赖: pip install pywin32 pillow", file=sys.stderr)
        return 2
    print(f"computer-use selfcheck | python {sys.version.split()[0]} | dpi_mode={ljqCtrl.DPI_AWARENESS_MODE} "
          f"| dpi_scale={ljqCtrl.dpi_scale} | screen {ljqCtrl.swidth}x{ljqCtrl.sheight}\n")
    for name in selected:
        try:
            CHECKS[name]()
        except Exception as exc:
            check(f"{name}: 用例异常", False, repr(exc))
    failed = [r for r in RESULTS if not r["ok"]]
    summary = {"total": len(RESULTS), "failed": len(failed), "results": RESULTS}
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    if a.json:
        Path(a.json).write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n{'ALL PASS' if not failed else str(len(failed)) + ' FAILED'} ({len(RESULTS)} checks)")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
