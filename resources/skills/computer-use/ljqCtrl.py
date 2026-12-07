"""
PiDesktop computer-use skill — Windows 窗口探测与控制（低延迟高精度版）

源自 GenericAgent 项目 memory/ljqCtrl.py 与 memory/ljqCtrlBg.py（MIT License,
Copyright (c) 2025 lsdefine），按 PiDesktop 最小集裁剪并持续打磨：仅依赖
pywin32 + pillow，去除 numpy/cv2/windows-capture 依赖。

依赖: pip install pywin32 pillow
CRITICAL: 严禁在此工具链中 import pyautogui（会污染 win32api 导致逻辑冲突）。

坐标语义（先读这条）
- 本模块所有坐标（Click/Scroll/Drag/ClientOrigin/ClientRectScreen/截图内坐标）一律是
  **屏幕物理像素**。进程开头优先调用 Per-Monitor DPI Aware v2（失败依次回退
  SetProcessDpiAwareness(2) / SetProcessDPIAware），100%/125%/150% 及多屏异缩放下直接可用。
- dpi_scale 在 DPI-aware 进程内**恒等于 1.0**，仅用于换算**外部来源的逻辑坐标**
  （例如字体度量、某 SDK 返回的 DIP 坐标）：物理 = 逻辑 × dpi_scale。**不要**用它去除
  截图坐标或客户区坐标。

Quick Reference:
- ListWindows(visible_only=True) -> [{hwnd,title,class,rect,visible}]
- FindWindow(name, exact=False, class_name=None) -> hwnd
- FindWindowMatches(name, ...) -> [{hwnd,title,class,exact}]（精确同名优先）
- RootWindow(hwnd) / WindowAt(x, y) / SameApp(a, b)
- Foreground() -> {hwnd,title,class}
- Activate(hwnd, verify=True): 已在前台 0ms 短路；切前台走 15ms 步进轮询；最小化等待还原稳定
- GrabWindowBest(hwnd_or_title) -> PIL Image（后台优先，不激活不遮挡，失败回退前台）
- GrabWindow(hwnd_or_title) / GrabWindowBg(hwnd_or_title)
- ClientOrigin(hwnd) / ClientSize(hwnd) / ClientRectScreen(hwnd)
- Click(x, y, check=True, double=False, button='left', modifiers=None, hwnd=None, guard=True, fast_check=False)
- Scroll(x, y, delta, horizontal=False, hwnd=None, guard=True)
- Drag(x1, y1, x2, y2, steps=12, duration=0.18, button='left', hwnd=None, guard=True)
- Hover(x, y, hwnd=None, guard=True)
- ForegroundGuard(hwnd, action='输入') -> None 或拒绝报告 dict
- Press(cmd): SendInput + KEYEVENTF_EXTENDEDKEY（支持 ctrl++、up/down/left/right、win 等）
- SendUnicodeText(text): SendInput KEYEVENTF_UNICODE 直接注入（0 剪贴板污染、终端可用）
- type_text(text, method='auto'): 短单行文本走 Unicode，长文本/含换行走剪贴板+智能等消化
"""
import ctypes
from ctypes import wintypes
import time

import win32api
import win32clipboard
import win32con
import win32gui
import win32process

# 逻辑/物理坐标比。DPI-aware 进程内恒为 1.0，仅用于换算外部来源的逻辑坐标。
dpi_scale = 1.0

try:
    from PIL import Image, ImageChops, ImageGrab
except ImportError:
    Image = ImageChops = ImageGrab = None  # type: ignore[assignment]


def EnableDpiAwareness() -> str:
    """开启最高级别的 Windows DPI 感知，确保多屏异缩放下坐标始终是物理像素。"""
    try:
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
        fn = ctypes.windll.user32.SetProcessDpiAwarenessContext
        fn.argtypes = [ctypes.c_void_p]
        fn.restype = wintypes.BOOL
        if fn(ctypes.c_void_p(-4)):
            return "per_monitor_v2"
    except Exception:
        pass
    try:
        # PROCESS_PER_MONITOR_DPI_AWARE = 2
        if ctypes.windll.shcore.SetProcessDpiAwareness(2) == 0:
            return "per_monitor_v1"
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
        return "system"
    except Exception:
        return "none"


DPI_AWARENESS_MODE = EnableDpiAwareness()


# 全屏抓图 / 后台渲染帧的虚拟桌面原点（多屏时副屏可能落在负坐标）
def _virtual_origin():
    return (
        int(win32api.GetSystemMetrics(win32con.SM_XVIRTUALSCREEN)),
        int(win32api.GetSystemMetrics(win32con.SM_YVIRTUALSCREEN)),
    )


def _virtual_bounds():
    vx, vy = _virtual_origin()
    vw = int(win32api.GetSystemMetrics(win32con.SM_CXVIRTUALSCREEN))
    vh = int(win32api.GetSystemMetrics(win32con.SM_CYVIRTUALSCREEN))
    return (vx, vy, vx + vw, vy + vh)


# PrintWindow 标志位（只用 CLIENTONLY 会让 DWM 合成窗口全黑）
PW_CLIENTONLY = 0x00000001
PW_RENDERFULLCONTENT = 0x00000002

_hdc = ctypes.windll.user32.GetDC(0)
swidth = ctypes.windll.gdi32.GetDeviceCaps(_hdc, 118)   # DESKTOPHORZRES（物理）
sheight = ctypes.windll.gdi32.GetDeviceCaps(_hdc, 117)  # DESKTOPVERTRES（物理）
ctypes.windll.user32.ReleaseDC(0, _hdc)
cwidth = win32api.GetSystemMetrics(win32con.SM_CXSCREEN)   # 逻辑
cheight = win32api.GetSystemMetrics(win32con.SM_CYSCREEN)  # 逻辑
dpi_scale = (cwidth / swidth) if swidth else 1.0

HwndLike = (int, str)

# ---------------------------------------------------------------- Win32 ctypes (SendInput / GUITHREADINFO)

_ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x01000
SMTO_ABORTIFHUNG = 0x0002


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", _MOUSEINPUT),
        ("ki", _KEYBDINPUT),
        ("hi", _HARDWAREINPUT),
    ]


class _INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("u", _INPUT_UNION),
    ]


class _GUITHREADINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("hwndActive", wintypes.HWND),
        ("hwndFocus", wintypes.HWND),
        ("hwndCapture", wintypes.HWND),
        ("hwndMenuOwner", wintypes.HWND),
        ("hwndMoveSize", wintypes.HWND),
        ("hwndCaret", wintypes.HWND),
        ("rcCaret", wintypes.RECT),
    ]


_SendInput = ctypes.windll.user32.SendInput
_SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
_SendInput.restype = wintypes.UINT

_GetGUIThreadInfo = ctypes.windll.user32.GetGUIThreadInfo
_GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(_GUITHREADINFO)]
_GetGUIThreadInfo.restype = wintypes.BOOL

_SendMessageTimeoutW = ctypes.windll.user32.SendMessageTimeoutW
_SendMessageTimeoutW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    wintypes.WPARAM,
    wintypes.LPARAM,
    wintypes.UINT,
    wintypes.UINT,
    ctypes.POINTER(_ULONG_PTR),
]
_SendMessageTimeoutW.restype = _ULONG_PTR


def _send_inputs(inputs):
    if not inputs:
        return 0
    arr = (_INPUT * len(inputs))(*inputs)
    return int(_SendInput(len(inputs), arr, ctypes.sizeof(_INPUT)))


def _gui_focus_state(hwnd):
    """读取目标窗口线程的焦点控件与插入符状态（微秒级），用于点输入框早停。"""
    if not hwnd:
        return None
    try:
        tid, _ = win32process.GetWindowThreadProcessId(int(hwnd))
        if not tid:
            return None
        info = _GUITHREADINFO()
        info.cbSize = ctypes.sizeof(_GUITHREADINFO)
        if not _GetGUIThreadInfo(tid, ctypes.byref(info)):
            return None
        rc = info.rcCaret
        return (
            int(info.hwndFocus or 0),
            int(info.hwndCaret or 0),
            (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom)),
        )
    except Exception:
        return None


def _wait_window_queue_idle(hwnd, timeout_ms: int = 350):
    """向目标窗口发 WM_NULL 等待其消息泵消费完已排队的粘贴/按键消息。"""
    if not hwnd:
        return False
    try:
        res = _ULONG_PTR(0)
        ok = _SendMessageTimeoutW(int(hwnd), 0, 0, 0, SMTO_ABORTIFHUNG, int(timeout_ms), ctypes.byref(res))
        return bool(ok)
    except Exception:
        return False


def _resolve_hwnd(hwnd_or_name):
    if isinstance(hwnd_or_name, int):
        if not win32gui.IsWindow(hwnd_or_name):
            raise RuntimeError(f"invalid hwnd: {hwnd_or_name!r}")
        return hwnd_or_name
    s = str(hwnd_or_name)
    if s.isdigit():
        h = int(s)
        if not win32gui.IsWindow(h):
            raise RuntimeError(f"invalid hwnd: {h!r}")
        return h
    return FindWindow(s)


# ---------------------------------------------------------------- 窗口枚举

def ListWindows(visible_only: bool = True):
    """枚举顶层窗口。visible_only=False 时包含无标题的隐藏窗口。"""
    rows = []

    def each(hwnd, _):
        title = win32gui.GetWindowText(hwnd)
        vis = win32gui.IsWindowVisible(hwnd)
        if (vis or not visible_only) and (title or not visible_only):
            rows.append({
                "hwnd": int(hwnd),
                "title": title,
                "class": win32gui.GetClassName(hwnd),
                "rect": tuple(map(int, win32gui.GetWindowRect(hwnd))),
                "visible": bool(vis),
            })
        return True

    win32gui.EnumWindows(each, None)
    return rows


def FindWindowMatches(name: str, class_name=None, visible_only: bool = True, limit: int = 8):
    """按标题找窗口，返回**候选列表**（精确同名优先，其次子串匹配）。"""
    needle = str(name).lower()
    exact_rows, partial_rows = [], []
    for row in ListWindows(visible_only):
        title = row["title"] or ""
        if class_name is not None and row["class"] != class_name:
            continue
        if title == name:
            exact_rows.append({**row, "exact": True})
        elif needle and needle in title.lower():
            partial_rows.append({**row, "exact": False})
    return (exact_rows + partial_rows)[:limit]


def FindWindow(name: str, exact: bool = False, class_name=None, visible_only: bool = True) -> int:
    """按标题（默认子串、大小写不敏感；**精确同名优先**）或类名找窗口，返回 hwnd。"""
    rows = FindWindowMatches(name, class_name=class_name, visible_only=visible_only)
    if exact:
        rows = [r for r in rows if r["exact"]]
    if not rows:
        raise RuntimeError(f"window not found: {name!r}")
    return int(rows[0]["hwnd"])


def Foreground():
    """当前前台窗口信息。拿不到时安全返回空字符串，不抛异常。"""
    hwnd = win32gui.GetForegroundWindow() or 0
    if not hwnd or not win32gui.IsWindow(hwnd):
        return {"hwnd": int(hwnd), "title": "", "class": ""}
    try:
        return {"hwnd": int(hwnd), "title": win32gui.GetWindowText(hwnd), "class": win32gui.GetClassName(hwnd)}
    except Exception:
        return {"hwnd": int(hwnd), "title": "", "class": ""}


# ---------------------------------------------------------------- 前台/坐标

def _wait_restored(hwnd, timeout: float = 0.25):
    """最小化恢复后等待窗口脱离 Iconic 且客户区尺寸稳定，避免还原动画中途拿错原点。"""
    deadline = time.monotonic() + timeout
    prev_rect = None
    stable_ticks = 0
    while time.monotonic() < deadline:
        if not IsMinimized(hwnd):
            try:
                w, h = ClientSize(hwnd)
                if w > 0 and h > 0:
                    ox, oy = ClientOrigin(hwnd)
                    cur = (ox, oy, w, h)
                    if cur == prev_rect:
                        stable_ticks += 1
                        if stable_ticks >= 2:
                            return True
                    else:
                        prev_rect = cur
                        stable_ticks = 0
            except Exception:
                pass
        time.sleep(0.015)
    return not IsMinimized(hwnd)


def Activate(hwnd, verify: bool = True):
    """稳定切换前台窗口。

    低延迟优化：
    - 目标未最小化且已在前台时 0ms 直接返回（不睡 170ms，也不发多余 Alt-up 干扰菜单栏）。
    - 需要切换时用 15ms 步进轮询 GetForegroundWindow（通常 15-30ms 即就绪，上限 150ms）。
    - 最小化窗口还原时等待客户区稳定，防止动画中途拿错坐标。
    """
    if isinstance(hwnd, str):
        hwnd = _resolve_hwnd(hwnd)
    hwnd = int(hwnd)
    minimized = IsMinimized(hwnd)
    if not minimized and win32gui.GetForegroundWindow() == hwnd:
        return True
    if minimized:
        ctypes.windll.user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        _wait_restored(hwnd, timeout=0.25)
    # 仅在确实需要切前台时发假 Alt-up 绕过前台锁
    if win32gui.GetForegroundWindow() != hwnd:
        ctypes.windll.user32.keybd_event(0x12, 0, 2, 0)  # VK_MENU up
        time.sleep(0.01)
        try:
            win32gui.SetForegroundWindow(hwnd)
        except Exception:
            ctypes.windll.user32.BringWindowToTop(hwnd)
            ctypes.windll.user32.SetFocus(hwnd)
        # 步进轮询直到切前台生效（上限 150ms）
        deadline = time.monotonic() + 0.15
        while time.monotonic() < deadline:
            if win32gui.GetForegroundWindow() == hwnd:
                break
            time.sleep(0.015)
    if verify:
        fg = win32gui.GetForegroundWindow()
        if fg != hwnd and not SameApp(fg, hwnd):
            print(f"[Activate] ⚠️ 前台切换未生效：想要 hwnd={hwnd}（{safe_title(hwnd)!r}），"
                  f"实际前台 hwnd={fg}（{safe_title(fg)!r}）——后续键盘/点击可能落到别的窗口")
            return False
    return True


activate = Activate


def ForegroundGuard(hwnd, action="输入"):
    """把目标窗口切到前台并核对；**切不到（且不属于同进程窗口）就返回拒绝报告**。"""
    if isinstance(hwnd, str):
        hwnd = _resolve_hwnd(hwnd)
    hwnd = int(hwnd)
    Activate(hwnd)
    fg = Foreground()
    if fg["hwnd"] == hwnd or SameApp(fg["hwnd"], hwnd):
        return None
    advice = (
        f"**未{action}**：目标窗口 hwnd={hwnd}（{safe_title(hwnd)!r}）没能切到前台，"
        f"当前前台是 hwnd={fg['hwnd']}（{fg['title']!r}）——继续输入/按键会落到这个窗口里。"
        f"先把目标窗口点一下切到前台再试，或重新 computer_windows 核对 hwnd/标题。"
    )
    print(f"[Guard] refused_foreground | 未{action}：前台是 hwnd={fg['hwnd']}（{fg['title']!r}），"
          f"目标 hwnd={hwnd}（{safe_title(hwnd)!r}）")
    print(f"[Guard] 建议：{advice}")
    return {
        "ok": False,
        "refused": True,
        "error": advice,
        "verdict": "refused_foreground",
        "advice": advice,
        "title": safe_title(hwnd),
        "fg_hwnd": int(fg["hwnd"]),
        "fg_title": fg["title"],
    }


def safe_title(hwnd) -> str:
    """标题读取不怕失效句柄。"""
    try:
        return win32gui.GetWindowText(int(hwnd))
    except Exception:
        return ""


def RootWindow(hwnd) -> int:
    """取顶层窗口句柄（GA_ROOT=2）。"""
    try:
        return int(win32gui.GetAncestor(int(hwnd), 2) or hwnd)
    except Exception:
        return int(hwnd)


def WindowAt(x, y) -> int:
    """屏幕物理坐标 (x, y) 处**最顶层**的窗口（根窗口）。返回 0 表示无窗口/桌面。"""
    try:
        h = win32gui.WindowFromPoint((int(x), int(y)))
    except Exception:
        return 0
    return RootWindow(h) if h else 0


def WindowPid(hwnd) -> int:
    """窗口所属进程 id（0 表示取不到）。"""
    try:
        return int(win32process.GetWindowThreadProcessId(int(hwnd))[1])
    except Exception:
        return 0


def SameApp(a, b) -> bool:
    """两个窗口句柄是否属于同一个进程（用于放行同应用的弹出层/菜单/子对话框）。"""
    if not a or not b:
        return False
    if int(a) == int(b):
        return True
    pa, pb = WindowPid(a), WindowPid(b)
    return bool(pa) and pa == pb


def ClientOrigin(hwnd_or_name):
    """客户区原点的屏幕物理坐标。"""
    return tuple(map(int, win32gui.ClientToScreen(_resolve_hwnd(hwnd_or_name), (0, 0))))


def ClientSize(hwnd_or_name):
    left, top, right, bottom = win32gui.GetClientRect(_resolve_hwnd(hwnd_or_name))
    return int(right - left), int(bottom - top)


def ClientRectScreen(hwnd_or_name):
    """客户区的屏幕物理矩形 (l, t, r, b)。"""
    x, y = ClientOrigin(hwnd_or_name)
    w, h = ClientSize(hwnd_or_name)
    return x, y, x + w, y + h


# ---------------------------------------------------------------- 截图

def _grab_screen(bbox=None):
    """屏幕抓图（物理像素坐标，支持多屏负坐标）。"""
    if ImageGrab is None:
        raise RuntimeError("Pillow 未安装: pip install pillow")
    if bbox is None:
        return ImageGrab.grab(all_screens=True)
    return ImageGrab.grab(tuple(int(v) for v in bbox), all_screens=True)


def GrabWindow(hwnd):
    """前台客户区截图（先 Activate）。`img.info['cu_fg_ok']` 报告前台是否就是目标窗口。"""
    if ImageGrab is None:
        raise RuntimeError("Pillow 未安装: pip install pillow")
    hwnd = _resolve_hwnd(hwnd)
    already_fg = (not IsMinimized(hwnd)) and (win32gui.GetForegroundWindow() == hwnd)
    Activate(hwnd)
    if not already_fg:
        time.sleep(0.12)  # 刚切到前台时给 DWM 合成留少量帧时间
    left, top = win32gui.ClientToScreen(hwnd, (0, 0))
    cr = win32gui.GetClientRect(hwnd)  # (0, 0, w, h)
    bbox = (left, top, left + cr[2], top + cr[3])
    fg = win32gui.GetForegroundWindow()
    fg_ok = (fg == hwnd) or SameApp(fg, hwnd)
    if not fg_ok:
        print(f"[GrabWindow] ⚠️ 截图时前台不是目标窗口：想要 hwnd={hwnd}（{safe_title(hwnd)!r}），"
              f"实际前台 hwnd={fg}（{safe_title(fg)!r}）——这张图可能不是你想要的，"
              f"先核对窗口标题或重新 Activate 后再截")
    img = _grab_screen(bbox)
    img.info.update({
        "cu_hwnd": hwnd,
        "cu_title": safe_title(hwnd),
        "cu_fg_hwnd": int(fg),
        "cu_fg_title": safe_title(fg),
        "cu_fg_ok": fg_ok,
        "cu_client_origin": (int(left), int(top)),
        "cu_client_size": (int(cr[2]), int(cr[3])),
        "cu_bbox": tuple(int(v) for v in bbox),
    })
    return img


def _grab_printwindow(hwnd, size, flags=PW_CLIENTONLY | PW_RENDERFULLCONTENT):
    """PrintWindow 截到 (w, h) 位图（flags 默认 3 = PW_CLIENTONLY | PW_RENDERFULLCONTENT）。"""
    import win32ui
    w, h = size
    hdc = win32gui.GetWindowDC(hwnd)
    src = win32ui.CreateDCFromHandle(hdc)
    mem = src.CreateCompatibleDC()
    bmp = win32ui.CreateBitmap()
    bmp.CreateCompatibleBitmap(src, w, h)
    old = mem.SelectObject(bmp)
    try:
        ok = bool(ctypes.windll.user32.PrintWindow(hwnd, mem.GetSafeHdc(), flags))
        info, bits = bmp.GetInfo(), bmp.GetBitmapBits(True)
        image = Image.frombuffer("RGB", (info["bmWidth"], info["bmHeight"]), bits, "raw", "BGRX", 0, 1).copy()
        return image, ok
    finally:
        mem.SelectObject(old)
        win32gui.DeleteObject(bmp.GetHandle())
        mem.DeleteDC()
        src.DeleteDC()
        win32gui.ReleaseDC(hwnd, hdc)


def GrabWindowBg(hwnd_or_name, flags=PW_CLIENTONLY | PW_RENDERFULLCONTENT):
    """后台客户区截图（PrintWindow flags=3，不激活窗口、不受遮挡）。"""
    hwnd = _resolve_hwnd(hwnd_or_name)
    w, h = ClientSize(hwnd)
    if min(w, h) <= 0:
        raise RuntimeError(f"empty client area for hwnd={hwnd}")
    image, ok = _grab_printwindow(hwnd, (w, h), flags)
    if not ok:
        raise RuntimeError("PrintWindow failed（目标窗口可能不支持后台截图，改用 GrabWindow）")
    image.info.update({"cu_hwnd": hwnd, "cu_title": safe_title(hwnd), "cu_bg": True, "cu_client_size": (w, h)})
    return image


grab_window_bg = GrabWindowBg

BG_BLANK_MAX_LEVEL = 2


def _is_blank(img) -> bool:
    """全黑/近全黑帧判定（对大图降采样后检查灰度上限，避免 4K 全图遍历）。"""
    try:
        sample = img
        if max(img.size) > 480:
            sample = img.resize((max(1, img.size[0] // 4), max(1, img.size[1] // 4)), Image.NEAREST)
        return int(sample.convert("L").getextrema()[1]) <= BG_BLANK_MAX_LEVEL
    except Exception:
        return False


def _crop(img, box):
    """按图像内部 (l, t, r, b) 裁剪，越界自动收进图像内；无效区域返回 None。"""
    if img is None or box is None:
        return None
    left, top, right, bottom = (int(v) for v in box)
    left, top = max(0, left), max(0, top)
    right, bottom = min(img.size[0], right), min(img.size[1], bottom)
    if right <= left or bottom <= top:
        return None
    return img.crop((left, top, right, bottom))


def _crop_relative(img, origin, box):
    """按屏幕物理坐标 box 从以 origin=(ox, oy) 为左上角的截图里裁剪。"""
    if img is None or box is None:
        return None
    ox, oy = origin
    left, top, right, bottom = box
    return _crop(img, (left - ox, top - oy, right - ox, bottom - oy))


def _crop_screen(img, box):
    """按屏幕物理坐标裁剪全屏抓图（自动扣掉多屏虚拟桌面原点）。"""
    return _crop_relative(img, _virtual_origin(), box)


def _clamp_box_to_virtual(box):
    """将屏幕物理矩形收进虚拟桌面范围，避免越界抓图异常。"""
    if box is None:
        return None
    vx1, vy1, vx2, vy2 = _virtual_bounds()
    l = max(vx1, int(box[0]))
    t = max(vy1, int(box[1]))
    r = min(vx2, int(box[2]))
    b = min(vy2, int(box[3]))
    if r <= l or b <= t:
        return None
    return (l, t, r, b)


def _union_box(a, b):
    if a is None:
        return b
    if b is None:
        return a
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def _client_rect(hwnd):
    """客户区屏幕矩形；窗口最小化/尺寸为 0 时返回 None。"""
    if hwnd is None:
        return None
    try:
        w, h = ClientSize(hwnd)
        if min(w, h) <= 0:
            return None
        left, top = ClientOrigin(hwnd)
        return (left, top, left + w, top + h)
    except Exception:
        return None


def _client_grab_bg(hwnd):
    """当前后台渲染帧（PrintWindow），失败/全黑/最小化时返回 None。"""
    if hwnd is None:
        return None
    try:
        w, h = ClientSize(hwnd)
        if min(w, h) <= 0:
            return None
        image, ok = _grab_printwindow(hwnd, (w, h))
        if not ok or _is_blank(image):
            return None
        return image
    except Exception:
        return None


def IsMinimized(hwnd) -> bool:
    """窗口是否最小化。"""
    try:
        return bool(ctypes.windll.user32.IsIconic(int(hwnd)))
    except Exception:
        return False


def GrabWindowBest(hwnd_or_name):
    """截图首选入口：**后台优先**（不激活、不抢焦点、不受遮挡），必要时回退前台。"""
    hwnd = _resolve_hwnd(hwnd_or_name)
    restored = False
    if IsMinimized(hwnd):
        ctypes.windll.user32.ShowWindow(hwnd, 9)   # SW_RESTORE
        restored = True
        _wait_restored(hwnd, timeout=0.25)
    try:
        image = GrabWindowBg(hwnd)
        if _is_blank(image):
            raise RuntimeError("background frame is blank")
        image.info.update({"cu_mode": "background", "cu_restored": restored, "cu_fg_ok": True})
        return image
    except Exception:
        image = GrabWindow(hwnd)
        image.info.update({"cu_mode": "foreground", "cu_restored": restored})
        return image


def ScreenCapAt(x, y, r=100):
    """以物理坐标 (x, y) 为中心 ±r 的屏幕截图 → PIL Image。"""
    return _grab_screen((int(x - r), int(y - r), int(x + r), int(y + r)))


# ---------------------------------------------------------------- 鼠标

_MOUSE_FLAGS = {
    "left": (win32con.MOUSEEVENTF_LEFTDOWN, win32con.MOUSEEVENTF_LEFTUP),
    "right": (win32con.MOUSEEVENTF_RIGHTDOWN, win32con.MOUSEEVENTF_RIGHTUP),
    "middle": (win32con.MOUSEEVENTF_MIDDLEDOWN, win32con.MOUSEEVENTF_MIDDLEUP),
}


def MouseDown():
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN, 0, 0)


def MouseUp():
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP, 0, 0)


def MouseDownBtn(button: str = "left"):
    down_flag = _MOUSE_FLAGS.get(button, _MOUSE_FLAGS["left"])[0]
    win32api.mouse_event(down_flag, 0, 0)


def MouseUpBtn(button: str = "left"):
    up_flag = _MOUSE_FLAGS.get(button, _MOUSE_FLAGS["left"])[1]
    win32api.mouse_event(up_flag, 0, 0)


def MouseClick(staytime=0.02, button: str = "left"):
    MouseDownBtn(button)
    if staytime > 0:
        time.sleep(staytime)
    MouseUpBtn(button)
    time.sleep(0.015)


def MouseDClick(staytime=0.015, gap=0.02):
    MouseDownBtn("left")
    if staytime > 0:
        time.sleep(staytime)
    MouseUpBtn("left")
    if gap > 0:
        time.sleep(gap)
    MouseDownBtn("left")
    if staytime > 0:
        time.sleep(staytime)
    MouseUpBtn("left")
    time.sleep(0.015)


def SetCursorPos(z, delay: float = 0.015):
    """移动鼠标到物理坐标 z=(x, y)。"""
    win32api.SetCursorPos(tuple(int(v) for v in z))
    if delay > 0:
        time.sleep(delay)


def _pixels_changed(im1, im2) -> bool:
    if im1.size != im2.size:
        return True
    return ImageChops.difference(im1, im2).getbbox() is not None


# 客户区变化判定阈值：本机连续两帧基噪 ~0.0001，取 10× 余量。
CLICK_CHANGE_RATIO = 0.001

# 点击后的轮询策略：有变化或光标/焦点切换立即早停；静态区域走满预算。
CLICK_SETTLE_MS = 400
CLICK_POLL_MS = 35
CLICK_FIRST_DELAY_MS = 45


def _diff_ratio(im1, im2) -> float:
    """0~1：两图逐像素（灰阶）不同像素占比。大图按 1/4 缩略图比对（快 8×）。"""
    if im1.size != im2.size:
        return 1.0
    a, b = im1, im2
    if max(a.size) > 480:
        ns = (max(1, a.size[0] // 4), max(1, a.size[1] // 4))
        a = a.resize(ns, Image.NEAREST)
        b = b.resize(ns, Image.NEAREST)
    a, b = a.convert("L"), b.convert("L")
    total = a.size[0] * a.size[1]
    if total == 0:
        return 0.0
    same = ImageChops.difference(a, b).histogram()[0]
    return 1.0 - same / total


def _client_grab(hwnd):
    """当前屏幕上的目标客户区图像（不激活，纯读数）。"""
    cr = win32gui.GetClientRect(hwnd)
    if min(cr[2], cr[3]) <= 0:
        return None
    left, top = win32gui.ClientToScreen(hwnd, (0, 0))
    return _grab_screen((int(left), int(top), int(left + cr[2]), int(top + cr[3])))


def _check_hit_guard(x: int, y: int, hwnd, action_label: str = "点击", guard: bool = True):
    """检查 (x, y) 处的顶层窗口。越界且不属于同进程时返回 refused_hit 报告，否则返回 (None, hit, in_client)。"""
    in_client = None
    if hwnd is not None:
        ox, oy = win32gui.ClientToScreen(hwnd, (0, 0))
        cw, ch = ClientSize(hwnd)
        in_client = ox <= x < ox + cw and oy <= y < oy + ch
    hit = WindowAt(x, y)
    if hwnd is not None and guard and not SameApp(hit, hwnd):
        advice = (
            f"**未{action_label}**：坐标 ({x}, {y}) 上的顶层窗口是 hwnd={hit}（{safe_title(hit)!r}），"
            f"既不是目标 hwnd={hwnd}（{safe_title(hwnd)!r}）也不属于它的进程——"
            f"操作下去就是在别的窗口里误操作。先重新 computer_screenshot 核对坐标，"
            f"或先把目标窗口调到前台；确认无误可用 guard=False 强制执行。"
        )
        print(f"[Click check] refused_hit | 未{action_label}：该坐标上是 hwnd={hit}（{safe_title(hit)!r}），"
              f"目标 hwnd={hwnd}（{safe_title(hwnd)!r}）")
        print(f"[Click check] 建议：{advice}")
        return {
            "ok": False,
            "refused": True,
            "error": advice,
            "verdict": "refused_hit",
            "advice": advice,
            "screen": [x, y],
            "hit_hwnd": hit,
            "hit_title": safe_title(hit),
            "hit_ok": False,
            "in_client": in_client,
        }, hit, in_client
    return None, hit, in_client


def _hold_modifiers(modifiers, down: bool):
    if not modifiers:
        return
    names = [str(m).lower() for m in modifiers]
    seq = names if down else list(reversed(names))
    inputs = []
    for name in seq:
        if name not in VK_CODE:
            raise RuntimeError(f"unknown modifier key: {name!r}")
        inputs.append(_make_key_input(VK_CODE[name], key_up=not down))
    _send_inputs(inputs)


def Click(
    x,
    y=None,
    check=True,
    double=False,
    hwnd=None,
    guard=True,
    button="left",
    modifiers=None,
    fast_check=False,
):
    """屏幕物理坐标点击（支持 left/right/middle/double + 修饰键）。

    不变量保持：
    1. 点击前守卫（guard=True 且给了 hwnd）：坐标上不是目标窗口且不属于同进程直接拒绝（refused_hit）。
    2. 三信号验证：命中窗口（同进程弹出层按正常命中放行）+ 界面/局部/焦点变化（屏幕轮询 + 后台 PrintWindow 复核，无变化仅告警）+ 前台校验。
    低延迟优化：
    - 只抓 union(client_rect, roi_rect) 局部屏幕区域，不再每帧抓整张多屏虚拟桌面；
    - 1/4 缩略图算 diff_ratio（快 8×）；
    - 点输入框等小区域变化时，roi_changed 或焦点/光标（GetGUIThreadInfo）变化立即早停，告别空等满 500ms；
    - fast_check=True 用于复合操作（如 click+type 内部定位）：仍过命中守卫与前台校验，跳过耗时的全图轮询。
    """
    if y is None:
        x, y = int(x[0]), int(x[1])
    x, y = int(x), int(y)
    btn = str(button or "left").lower()
    if btn not in _MOUSE_FLAGS:
        raise RuntimeError(f"unsupported mouse button: {btn!r}（支持 left / right / middle）")
    hwnd = _resolve_hwnd(hwnd) if hwnd is not None else None
    ox = oy = None
    if hwnd is not None:
        ox, oy = win32gui.ClientToScreen(hwnd, (0, 0))

    refused, hit, in_client = _check_hit_guard(x, y, hwnd, action_label="点击", guard=guard)
    if refused is not None:
        return refused

    fg_before = win32gui.GetForegroundWindow()
    focus_before = _gui_focus_state(hwnd) if (check and not fast_check) else None
    client_rect = _client_rect(hwnd) if hwnd is not None else None
    roi_box = (x - 100, y - 100, x + 100, y + 100)
    capture_box = _clamp_box_to_virtual(_union_box(client_rect, roi_box))

    client_before = roi_before = bg_before = None
    if check and not fast_check:
        if capture_box is not None:
            before = _grab_screen(capture_box)
            origin = (capture_box[0], capture_box[1])
            client_before = _crop_relative(before, origin, client_rect) if client_rect else None
            roi_before = _crop_relative(before, origin, roi_box)
        bg_before = _client_grab_bg(hwnd) if hwnd is not None else None

    SetCursorPos((x, y))
    if modifiers:
        _hold_modifiers(modifiers, True)
    try:
        if double:
            MouseDClick()
        else:
            MouseClick(button=btn)
    finally:
        if modifiers:
            _hold_modifiers(modifiers, False)

    if not check:
        return ScreenCapAt(x, y)

    if fast_check:
        time.sleep(0.03)
        fg_after = win32gui.GetForegroundWindow()
        fg_title_after = safe_title(fg_after)
        hit_title = safe_title(hit) if hit else ""
        hit_same_app = (hwnd is None) or SameApp(hit, hwnd)
        fg_same_app = (hwnd is None) or SameApp(fg_after, hwnd)
        return {
            "ok": True,
            "double": bool(double),
            "button": btn,
            "screen": [x, y],
            "verdict": "changed" if (hit_same_app and fg_same_app) else ("warn_hit" if not hit_same_app else "warn_foreground"),
            "advice": "已快速点击定位。",
            "hit_hwnd": hit,
            "hit_title": hit_title,
            "hit_ok": bool(hit_same_app),
            "hit_same_app": bool(hit_same_app and hwnd is not None and hit != hwnd),
            "in_client": in_client,
            "client_changed": None,
            "client_diff_ratio": None,
            "client_change_source": None,
            "roi_changed": None,
            "fg_before": int(fg_before) if fg_before else 0,
            "fg_after": int(fg_after),
            "fg_title_after": fg_title_after,
            "fg_ok": bool(fg_same_app),
            "fg_same_app": bool(fg_same_app and hwnd is not None and fg_after != hwnd),
        }

    time.sleep(CLICK_FIRST_DELAY_MS / 1000)

    fg_after = win32gui.GetForegroundWindow()
    fg_title_after = safe_title(fg_after)
    hit_title = safe_title(hit) if hit else ""
    hit_same_app = (hwnd is None) or SameApp(hit, hwnd)
    hit_ok = hit_same_app
    hit_popup = bool(hwnd is not None and hit != hwnd and hit_same_app)

    screen_ratio = None
    roi_changed = None
    focus_changed = False
    after = None
    deadline = time.monotonic() + CLICK_SETTLE_MS / 1000
    while True:
        cur_client_rect = _client_rect(hwnd) if hwnd is not None else None
        cur_cap = _clamp_box_to_virtual(_union_box(cur_client_rect, roi_box)) or capture_box
        if cur_cap is not None:
            after = _grab_screen(cur_cap)
            origin = (cur_cap[0], cur_cap[1])
            if client_before is not None and cur_client_rect is not None:
                after_client = _crop_relative(after, origin, cur_client_rect)
                if after_client is not None and after_client.size == client_before.size:
                    screen_ratio = _diff_ratio(client_before, after_client)
                    if screen_ratio > CLICK_CHANGE_RATIO:
                        break
            if roi_before is not None:
                roi_after_now = _crop_relative(after, origin, roi_box)
                if roi_after_now is not None and _pixels_changed(roi_before, roi_after_now):
                    roi_changed = True
                    # 局部已变（如勾选/光标出现）：再留一帧机会看整体是否也跟上，不必傻等 400ms
                    break
        if focus_before is not None:
            focus_now = _gui_focus_state(hwnd)
            if focus_now is not None and focus_now != focus_before:
                focus_changed = True
                break
        if time.monotonic() >= deadline:
            break
        time.sleep(CLICK_POLL_MS / 1000)

    # 刷新一次点击后前台（弹窗/对话框可能稍晚几十毫秒才出现）
    fg_after = win32gui.GetForegroundWindow()
    fg_title_after = safe_title(fg_after)
    fg_same_app = (hwnd is None) or SameApp(fg_after, hwnd)
    fg_ok = fg_same_app
    fg_popup = bool(hwnd is not None and fg_after != hwnd and fg_same_app)

    if roi_changed is None and after is not None and roi_before is not None and cur_cap is not None:
        roi_after = _crop_relative(after, (cur_cap[0], cur_cap[1]), roi_box)
        try:
            roi_changed = _pixels_changed(roi_before, roi_after) if roi_after is not None else None
        except Exception:
            roi_changed = None

    client_changed = None
    client_diff_ratio = None
    change_source = None
    if client_before is not None:
        if screen_ratio is not None and screen_ratio > CLICK_CHANGE_RATIO:
            client_changed, client_diff_ratio, change_source = True, screen_ratio, "screen"
        else:
            bg_after = _client_grab_bg(hwnd)
            bg_ratio = None
            if bg_before is not None and bg_after is not None and bg_after.size == bg_before.size:
                bg_ratio = _diff_ratio(bg_before, bg_after)
            if bg_ratio is not None and bg_ratio > CLICK_CHANGE_RATIO:
                client_changed, client_diff_ratio, change_source = True, bg_ratio, "printwindow"
            else:
                client_changed = False
                client_diff_ratio = screen_ratio

    if not hit_ok:
        verdict = "warn_hit"
        advice = (
            f"点击坐标上的顶层窗口是 hwnd={hit}（{hit_title!r}），不是目标 "
            f"hwnd={hwnd}（{safe_title(hwnd)!r}）：坐标算错了或被其他窗口遮住，"
            f"重新截图核对（ListWindows 看 hwnd/标题，别猜）。"
        )
        if in_client:
            advice += " 该点确实在目标客户区矩形内，那就是被遮挡——先把目标窗口调到前台再点。"
    elif in_client is False and not hit_popup:
        verdict = "warn_client"
        advice = (
            f"点击落在了目标窗口上，但屏幕点 ({x}, {y}) **不在它的客户区内**"
            f"（客户区原点 ({ox}, {oy})，尺寸 {ClientSize(hwnd)}）——说明传进来的 x/y "
            f"不是这张截图的客户区坐标。重新 computer_screenshot 一张，用那张图的坐标系重新算。"
        )
    elif not fg_ok:
        verdict = "warn_foreground"
        advice = (
            f"点击落到了目标窗口上，但前台是 hwnd={fg_after}（{fg_title_after!r}）："
            f"后续键盘输入会落到这个窗口，需要键盘时先 Activate 目标窗口。"
        )
    elif client_changed is False and roi_changed is False and not focus_changed and not fg_popup:
        verdict = "warn_static"
        advice = (
            "点击后屏幕与后台渲染对比都没有变化——这可能**正常**（静态区域/无视觉"
            "回馈的控件），也可能点歪。判断依据优先看回执里的命中窗口与前台；需要"
            "确认效果就重新截图看界面状态，或在目标控件上用 computer_inspect 定位。**不要盲目重复点击。**"
        )
    elif client_changed is False:
        verdict = "changed"
        if fg_popup:
            advice = f"点击触发了同应用弹窗/子窗口「{fg_title_after}」，看起来生效了。"
        elif focus_changed:
            advice = "控件焦点/输入光标已切换，看起来生效了。"
        else:
            advice = "光标局部有变化，但目标客户区整体无变化——若预期点完后界面应有大变化，建议截图确认。"
    elif change_source == "printwindow":
        verdict = "changed"
        advice = "屏幕像素对比没有发现变化，但后台渲染帧确认界面已经改变（目标窗口可能被遮挡）——看起来生效了。"
    else:
        verdict = "changed"
        advice = "点击落到了目标窗口且界面有重绘，看起来生效了；关键动作仍建议截图确认。"

    report = {
        "ok": True,
        "double": bool(double),
        "button": btn,
        "screen": [x, y],
        "verdict": verdict,
        "advice": advice,
        "hit_hwnd": hit,
        "hit_title": hit_title,
        "hit_ok": bool(hit_ok),
        "hit_same_app": hit_popup,
        "in_client": in_client,
        "client_changed": client_changed,
        "client_diff_ratio": round(client_diff_ratio, 4) if client_diff_ratio is not None else None,
        "client_change_source": change_source,
        "roi_changed": roi_changed,
        "focus_changed": focus_changed,
        "fg_before": int(fg_before) if fg_before else 0,
        "fg_after": int(fg_after),
        "fg_title_after": fg_title_after,
        "fg_ok": bool(fg_ok),
        "fg_same_app": fg_popup,
    }
    bits = [
        f"命中 {'✓' if hit_ok else '⚠️ ' + repr(hit_title)}",
        f"客户区 {'✓' if in_client in (True, None) or hit_popup else '⚠️ 点不在客户区内'}",
        f"变化 {'有' if client_changed else '无' if client_changed is not None else '未测'}"
        f"(整体 {report['client_diff_ratio'] if report['client_diff_ratio'] is not None else '?'})"
        f"/{'有' if roi_changed else '无' if roi_changed is not None else '未测'}(局部)",
        f"fg: {fg_title_after!r}{'' if fg_ok else ' ⚠️ CHANGED'}",
    ]
    print(f"[Click check] {verdict} | " + " | ".join(bits))
    if verdict != "changed":
        print(f"[Click check] 建议：{advice}")
    return report


click = Click


def Scroll(x, y, delta: int = -3, horizontal: bool = False, hwnd=None, guard: bool = True):
    """在物理坐标 (x, y) 发送鼠标滚轮事件。delta 为格数（正=向上/向右，负=向下/向左）。"""
    x, y = int(x), int(y)
    hwnd = _resolve_hwnd(hwnd) if hwnd is not None else None
    refused, hit, in_client = _check_hit_guard(x, y, hwnd, action_label="滚动", guard=guard)
    if refused is not None:
        return refused
    SetCursorPos((x, y))
    flag = MOUSEEVENTF_HWHEEL if horizontal else MOUSEEVENTF_WHEEL
    wheel_data = int(delta) * 120
    inp = _INPUT(type=INPUT_MOUSE)
    inp.u.mi = _MOUSEINPUT(dx=0, dy=0, mouseData=ctypes.c_uint32(wheel_data).value, dwFlags=flag, time=0, dwExtraInfo=0)
    _send_inputs([inp])
    time.sleep(0.05)
    return {
        "ok": True,
        "screen": [x, y],
        "delta": int(delta),
        "horizontal": bool(horizontal),
        "hit_hwnd": hit,
        "hit_title": safe_title(hit),
        "in_client": in_client,
    }


def Hover(x, y, hwnd=None, guard: bool = True, settle: float = 0.08):
    """将鼠标悬停到物理坐标 (x, y)（用于展开悬停菜单/显示 tooltip）。"""
    x, y = int(x), int(y)
    hwnd = _resolve_hwnd(hwnd) if hwnd is not None else None
    refused, hit, in_client = _check_hit_guard(x, y, hwnd, action_label="悬停", guard=guard)
    if refused is not None:
        return refused
    SetCursorPos((x, y), delay=settle)
    return {
        "ok": True,
        "screen": [x, y],
        "hit_hwnd": hit,
        "hit_title": safe_title(hit),
        "in_client": in_client,
    }


def Drag(x1, y1, x2, y2, steps: int = 12, duration: float = 0.18, button: str = "left", hwnd=None, guard: bool = True):
    """从物理坐标 (x1, y1) 平滑拖动到 (x2, y2)。"""
    x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
    btn = str(button or "left").lower()
    if btn not in _MOUSE_FLAGS:
        raise RuntimeError(f"unsupported mouse button: {btn!r}")
    hwnd = _resolve_hwnd(hwnd) if hwnd is not None else None
    refused, hit, in_client = _check_hit_guard(x1, y1, hwnd, action_label="拖拽", guard=guard)
    if refused is not None:
        return refused
    steps = max(2, min(60, int(steps)))
    step_delay = max(0.005, float(duration) / steps)
    SetCursorPos((x1, y1), delay=0.02)
    MouseDownBtn(btn)
    try:
        time.sleep(0.02)
        for i in range(1, steps + 1):
            nx = int(round(x1 + (x2 - x1) * (i / steps)))
            ny = int(round(y1 + (y2 - y1) * (i / steps)))
            win32api.SetCursorPos((nx, ny))
            time.sleep(step_delay)
    finally:
        MouseUpBtn(btn)
    time.sleep(0.04)
    return {
        "ok": True,
        "from_screen": [x1, y1],
        "to_screen": [x2, y2],
        "button": btn,
        "hit_hwnd": hit,
        "hit_title": safe_title(hit),
        "in_client": in_client,
    }


# ---------------------------------------------------------------- 键盘

VK_CODE = {
    'backspace': 0x08, 'tab': 0x09, 'clear': 0x0C, 'enter': 0x0D, 'shift': 0x10,
    'ctrl': 0x11, 'alt': 0x12, 'pause': 0x13, 'caps_lock': 0x14, 'esc': 0x1B,
    'escape': 0x1B, 'space': 0x20, 'page_up': 0x21, 'page_down': 0x22, 'end': 0x23,
    'home': 0x24, 'left_arrow': 0x25, 'up_arrow': 0x26, 'right_arrow': 0x27,
    'down_arrow': 0x28, 'select': 0x29, 'print': 0x2A, 'execute': 0x2B,
    'print_screen': 0x2C, 'ins': 0x2D, 'del': 0x2E, 'help': 0x2F,
    '0': 0x30, '1': 0x31, '2': 0x32, '3': 0x33, '4': 0x34,
    '5': 0x35, '6': 0x36, '7': 0x37, '8': 0x38, '9': 0x39,
    'a': 0x41, 'b': 0x42, 'c': 0x43, 'd': 0x44, 'e': 0x45, 'f': 0x46, 'g': 0x47,
    'h': 0x48, 'i': 0x49, 'j': 0x4A, 'k': 0x4B, 'l': 0x4C, 'm': 0x4D, 'n': 0x4E,
    'o': 0x4F, 'p': 0x50, 'q': 0x51, 'r': 0x52, 's': 0x53, 't': 0x54, 'u': 0x55,
    'v': 0x56, 'w': 0x57, 'x': 0x58, 'y': 0x59, 'z': 0x5A,
    'numpad_0': 0x60, 'numpad_1': 0x61, 'numpad_2': 0x62, 'numpad_3': 0x63,
    'numpad_4': 0x64, 'numpad_5': 0x65, 'numpad_6': 0x66, 'numpad_7': 0x67,
    'numpad_8': 0x68, 'numpad_9': 0x69, 'multiply_key': 0x6A, 'add_key': 0x6B,
    'separator_key': 0x6C, 'subtract_key': 0x6D, 'decimal_key': 0x6E, 'divide_key': 0x6F,
    'f1': 0x70, 'f2': 0x71, 'f3': 0x72, 'f4': 0x73, 'f5': 0x74, 'f6': 0x75,
    'f7': 0x76, 'f8': 0x77, 'f9': 0x78, 'f10': 0x79, 'f11': 0x7A, 'f12': 0x7B,
    'num_lock': 0x90, 'scroll_lock': 0x91,
    'left_shift': 0xA0, 'right_shift': 0xA1, 'left_control': 0xA2, 'right_control': 0xA3,
    'left_menu': 0xA4, 'right_menu': 0xA5,
    'browser_back': 0xA6, 'browser_forward': 0xA7, 'browser_refresh': 0xA8,
    'browser_stop': 0xA9, 'browser_search': 0xAA, 'browser_favorites': 0xAB,
    'browser_start_and_home': 0xAC, 'volume_mute': 0xAD, 'volume_down': 0xAE,
    'volume_up': 0xAF, 'next_track': 0xB0, 'previous_track': 0xB1, 'stop_media': 0xB2,
    'play/pause_media': 0xB3, 'start_mail': 0xB4, 'select_media': 0xB5,
    'start_application_1': 0xB6, 'start_application_2': 0xB7,
    '+': 0xBB, ',': 0xBC, '-': 0xBD, '.': 0xBE, '/': 0xBF, '`': 0xC0,
    ';': 0xBA, '[': 0xDB, '\\': 0xDC, ']': 0xDD, "'": 0xDE,
}

VK_ALIASES = {
    "win": 0x5B, "windows": 0x5B, "meta": 0x5B, "cmd": 0x5B, "command": 0x5B, "lwin": 0x5B, "rwin": 0x5C,
    "return": 0x0D, "delete": 0x2E, "insert": 0x2D,
    "pageup": 0x21, "pgup": 0x21, "pagedown": 0x22, "pgdn": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "arrowleft": 0x25, "arrowup": 0x26, "arrowright": 0x27, "arrowdown": 0x28,
    "control": 0x11, "option": 0x12,
    "equal": 0xBB, "=": 0xBB, "plus": 0xBB, "minus": 0xBD,
    "comma": 0xBC, "period": 0xBE, "dot": 0xBE, "slash": 0xBF, "backslash": 0xDC,
    "semicolon": 0xBA, "quote": 0xDE, "grave": 0xC0, "backtick": 0xC0,
    "lbracket": 0xDB, "rbracket": 0xDD,
    "capslock": 0x14, "numlock": 0x90, "scrolllock": 0x91, "prtsc": 0x2C, "printscreen": 0x2C,
}
VK_CODE.update(VK_ALIASES)

# 导航/功能扩展键：SendInput 必须带 KEYEVENTF_EXTENDEDKEY，否则终端/远程桌面可能忽略或当成小键盘。
EXTENDED_VKS = {
    0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0xA3, 0xA5,
}


def _make_key_input(vk: int, key_up: bool = False):
    flags = 0
    if vk in EXTENDED_VKS:
        flags |= KEYEVENTF_EXTENDEDKEY
    if key_up:
        flags |= KEYEVENTF_KEYUP
    scan = int(ctypes.windll.user32.MapVirtualKeyW(vk, 0))
    inp = _INPUT(type=INPUT_KEYBOARD)
    inp.u.ki = _KEYBDINPUT(wVk=vk, wScan=scan, dwFlags=flags, time=0, dwExtraInfo=0)
    return inp


def _parse_key_chord(cmd):
    """解析组合键，正确支持 'ctrl++' / '+' / ['ctrl', 'shift', 't']。"""
    if isinstance(cmd, (list, tuple)):
        return [str(x).strip().lower() for x in cmd if str(x).strip()]
    raw = str(cmd).strip().lower()
    if not raw:
        return []
    if raw == "+":
        return ["+"]
    parts = []
    i = 0
    buf = []
    while i < len(raw):
        ch = raw[i]
        if ch == "+":
            if buf:
                parts.append("".join(buf).strip())
                buf = []
                # 若后面紧跟第二个 '+' 且到末尾（如 'ctrl++'），说明最后一个键是 '+'
                if i + 1 == len(raw) - 1 and raw[i + 1] == "+":
                    parts.append("+")
                    break
            else:
                parts.append("+")
        else:
            buf.append(ch)
        i += 1
    if buf:
        parts.append("".join(buf).strip())
    return [p for p in parts if p]


def Press(cmd, staytime: float = 0.012):
    """组合键（SendInput + 扩展键支持），如 Press('ctrl+v') / Press('down') / Press('ctrl++')。"""
    cmds = _parse_key_chord(cmd)
    if not cmds:
        raise RuntimeError("key name is empty")
    unknown = [z for z in cmds if z not in VK_CODE]
    if unknown:
        raise RuntimeError(
            "unknown key name: %s（可用：字母/数字、enter、esc、tab、space、backspace、"
            "delete、方向键 up/down/left/right、home、end、page_up、page_down、"
            "F1–F12、ctrl、shift、alt、win、plus/minus；组合键写法如 'ctrl+shift+t'）"
            % ", ".join(repr(z) for z in unknown)
        )
    down_inputs = [_make_key_input(VK_CODE[z], key_up=False) for z in cmds]
    up_inputs = [_make_key_input(VK_CODE[z], key_up=True) for z in reversed(cmds)]
    _send_inputs(down_inputs)
    if staytime > 0:
        time.sleep(staytime)
    _send_inputs(up_inputs)


press = Press


# ---------------------------------------------------------------- 剪贴板/文本输入

def _open_clipboard(retries: int = 6, delay: float = 0.06):
    """剪贴板是全局互斥资源，重试拿锁。"""
    last = None
    for _ in range(retries):
        try:
            win32clipboard.OpenClipboard()
            return
        except Exception as exc:
            last = exc
            time.sleep(delay)
    raise RuntimeError(f"剪贴板被其他进程占用，多次重试失败: {last!r}")


def SetClipboardText(text):
    """写入系统剪贴板（Unicode 文本）。"""
    _open_clipboard()
    try:
        win32clipboard.EmptyClipboard()
        win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, str(text))
    finally:
        win32clipboard.CloseClipboard()


def GetClipboardText():
    _open_clipboard()
    try:
        return win32clipboard.GetClipboardData(win32con.CF_UNICODETEXT) or ""
    finally:
        win32clipboard.CloseClipboard()


def TryGetClipboardText(default=None):
    """读剪贴板文本；剪贴板里是图片/文件等非文本时返回 default，不抛异常。"""
    try:
        if not win32clipboard.IsClipboardFormatAvailable(win32con.CF_UNICODETEXT):
            return default
        return GetClipboardText()
    except Exception:
        return default


def SendUnicodeText(text: str, chunk_size: int = 64):
    """通过 Win32 SendInput + KEYEVENTF_UNICODE 直接注入文本。

    优势：不碰用户剪贴板（零污染图片/文件剪贴板）、不需 400ms 剪贴板等待、
    不受中文输入法拦截、且支持不吃 Ctrl+V 的终端（如 xterm/CMD/PowerShell）。
    注意：换行符走 VK_RETURN；若不想在聊天框触发发送，多行文本请走 paste 模式。
    """
    s = str(text)
    if not s:
        return 0
    inputs = []
    i = 0
    while i < len(s):
        ch = s[i]
        if ch == "\r":
            if i + 1 < len(s) and s[i + 1] == "\n":
                i += 1
            inputs.append(_make_key_input(VK_CODE["enter"], key_up=False))
            inputs.append(_make_key_input(VK_CODE["enter"], key_up=True))
        elif ch == "\n":
            inputs.append(_make_key_input(VK_CODE["enter"], key_up=False))
            inputs.append(_make_key_input(VK_CODE["enter"], key_up=True))
        elif ch == "\t":
            inputs.append(_make_key_input(VK_CODE["tab"], key_up=False))
            inputs.append(_make_key_input(VK_CODE["tab"], key_up=True))
        else:
            # UTF-16LE 拆成 BMP 码元（含代理对 Emoji 支持）
            raw = ch.encode("utf-16-le")
            for off in range(0, len(raw), 2):
                unit = raw[off] | (raw[off + 1] << 8)
                d = _INPUT(type=INPUT_KEYBOARD)
                d.u.ki = _KEYBDINPUT(wVk=0, wScan=unit, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)
                u = _INPUT(type=INPUT_KEYBOARD)
                u.u.ki = _KEYBDINPUT(wVk=0, wScan=unit, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)
                inputs.append(d)
                inputs.append(u)
        i += 1
        if len(inputs) >= chunk_size * 2:
            _send_inputs(inputs)
            inputs = []
            time.sleep(0.005)
    if inputs:
        _send_inputs(inputs)
    time.sleep(0.02)
    return len(s)


def type_text(text, method: str = "auto", restore_clipboard: bool = True, hwnd=None):
    """向当前前台焦点输入文本。

    method:
    - 'auto'（默认）：单行且 ≤200 字符走 SendUnicodeText（0 剪贴板污染、快 ~400ms、终端可用）；
      含换行或 >200 字符走剪贴板 + Ctrl+V（防聊天框里换行误发，且大段文本瞬间粘完）。
    - 'unicode'：强制 SendUnicodeText。
    - 'paste'：强制剪贴板 + Ctrl+V（备份并恢复文本剪贴板，用 SendMessageTimeout 等消费替代盲睡）。
    返回 dict: {'method': 'unicode'|'paste', 'typed': int, 'clipboard_restored': bool|None}
    """
    s = str(text)
    mode = str(method or "auto").lower()
    if mode == "auto":
        use_unicode = ("\n" not in s and "\r" not in s and len(s) <= 200)
    elif mode == "unicode":
        use_unicode = True
    elif mode == "paste":
        use_unicode = False
    else:
        raise RuntimeError(f"unsupported type method: {mode!r}（支持 auto / unicode / paste）")

    if use_unicode:
        SendUnicodeText(s)
        return {"method": "unicode", "typed": len(s), "clipboard_restored": None}

    bak = TryGetClipboardText() if restore_clipboard else None
    SetClipboardText(s)
    time.sleep(0.025)
    Press("ctrl+v")
    time.sleep(0.06)
    target_fg = hwnd or win32gui.GetForegroundWindow()
    _wait_window_queue_idle(target_fg, timeout_ms=300)
    restored = False
    if bak is not None:
        try:
            SetClipboardText(bak)
            restored = True
        except Exception:
            restored = False
    return {"method": "paste", "typed": len(s), "clipboard_restored": restored if restore_clipboard else None}


# ---------------------------------------------------------------- 自检

def RunSelfCheck():
    """轻量自检：依赖 + 坐标体系 + 前后台截图一致性（不点鼠标、不动其他窗口）。"""
    print(f"dpi_mode: {DPI_AWARENESS_MODE} | physical: {swidth}x{sheight} | logical: {cwidth}x{cheight} | dpi_scale: {dpi_scale}")
    print(f"foreground: {Foreground()}")
    rows = ListWindows()
    print(f"visible windows: {len(rows)}")
    for row in rows[:10]:
        print(f"  hwnd={row['hwnd']:<8} class={row['class'][:24]:<24} title={row['title'][:40]}")
    fg = Foreground()
    if fg["hwnd"] and Image is not None:
        try:
            front = GrabWindow(fg["hwnd"])
            back = GrabWindowBg(fg["hwnd"])
            same = _pixels_changed(front, back)
            print(f"  screenshot: front {front.size} vs back {back.size} -> "
                  f"{'内容一致' if not same else '⚠️ 内容不一致（检查 PrintWindow flags）'}\n"
                  f"  foreground check: cu_fg_ok={front.info.get('cu_fg_ok')} title={front.info.get('cu_title')!r}")
        except Exception as exc:
            print(f"  screenshot check skipped: {exc!r}")
    print("ljqCtrl ready")


if __name__ == "__main__":
    RunSelfCheck()
