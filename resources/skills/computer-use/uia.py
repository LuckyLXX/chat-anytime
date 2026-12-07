"""
UIA 控件树探测与免坐标操作（computer-use skill 资产）

依赖: pip install uiautomation（纯 comtypes 封装 Windows UIAutomation COM）
配合同目录 ljqCtrl.py：坐标回退点击、窗口定位共用。

Quick Reference:
- Tree(window, depth=8, query=None) -> [{role,name,value,rect,enabled,auto_id,depth}]
- Snapshot(window, depth=10, query=None, interactive_only=True, include_offscreen=False, max_nodes=120)
    -> (nodes, live_controls) 过滤不可见/纯容器节点，坐标归一化为客户区相对坐标，供 @cN 体系使用
- Find(window, name=None, control_type=None, depth=12, exact=False) -> [控件摘要 dict]
- ClickEl(window, name=None, control_type=None, index=0, exact=False) -> 免坐标点击
- ClickControl(ctrl, hwnd=None, button='left', double=False) -> 直接对活控件执行 Pattern 或坐标回退
- SetTextEl(window, text, name=None, control_type='Edit', exact=False) -> ValuePattern 写文本
- GetValue(window, name=None, control_type=None, index=0, exact=False) -> 读控件当前值
"""
import ctypes
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import ljqCtrl
except ImportError:
    ljqCtrl = None
    try:
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        ctypes.windll.user32.SetProcessDPIAware()

import uiautomation as auto

auto.uiautomation.SetGlobalSearchTimeout(1.0)

_MAX_TREE_NODES = 300
_MAX_FIND_RESULTS = 20

# 交互型控件角色（Snapshot(interactive_only=True) 默认聚焦这些控件）
_INTERACTIVE_ROLES = {
    "ButtonControl",
    "CheckBoxControl",
    "ComboBoxControl",
    "DataItemControl",
    "DocumentControl",
    "EditControl",
    "HyperlinkControl",
    "ListItemControl",
    "MenuItemControl",
    "RadioButtonControl",
    "ScrollBarControl",
    "SliderControl",
    "SpinnerControl",
    "SplitButtonControl",
    "TabItemControl",
    "TreeItemControl",
}

# 纯布局容器：无名无值时跳过输出但继续递归其子树
_CONTAINER_ROLES = {
    "PaneControl",
    "GroupControl",
    "CustomControl",
    "WindowControl",
    "ToolBarControl",
    "MenuBarControl",
    "ListControl",
    "TreeControl",
    "TabControl",
    "TableControl",
    "HeaderControl",
}


def _resolve_root(window):
    """返回 (hwnd: int | None, root_control)。"""
    if isinstance(window, int) or str(window).isdigit():
        hwnd = int(window)
        ctrl = auto.ControlFromHandle(hwnd)
        if ctrl is None:
            raise RuntimeError(f"无效窗口句柄: {window}")
        return hwnd, ctrl
    if ljqCtrl:
        hwnd = ljqCtrl.FindWindow(str(window))
        ctrl = auto.ControlFromHandle(hwnd)
        if ctrl is None:
            raise RuntimeError(f"无法为窗口构建 UIA 根控件: hwnd={hwnd}")
        return hwnd, ctrl
    ctrl = auto.WindowControl(searchDepth=1, Name=str(window))
    hwnd = getattr(ctrl, "NativeWindowHandle", None) or None
    return hwnd, ctrl


def _root(window):
    return _resolve_root(window)[1]


def _safe_name(ctrl) -> str:
    try:
        return ctrl.Name or ""
    except Exception:
        return ""


def _safe_role(ctrl) -> str:
    try:
        return ctrl.ControlTypeName or ""
    except Exception:
        return ""


def _safe_offscreen(ctrl) -> bool:
    try:
        return bool(ctrl.IsOffscreen)
    except Exception:
        return False


def _name_matches(ctrl, name, exact):
    if name is None:
        return True
    actual = _safe_name(ctrl)
    if exact:
        return actual == name
    return name.lower() in actual.lower()


def _type_matches(ctrl, control_type):
    """控件类型匹配：'ListItem' 与 'ListItemControl' 视为相同。"""
    if control_type is None:
        return True
    want = str(control_type).lower().removesuffix("control")
    have = _safe_role(ctrl).lower().removesuffix("control")
    return want == have


def _safe_rect(ctrl):
    try:
        rect = ctrl.BoundingRectangle
        return [int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)]
    except Exception:
        return [0, 0, 0, 0]


def _safe_value(ctrl):
    try:
        vp = ctrl.GetPattern(auto.PatternId.ValuePattern)
        if vp:
            val = vp.Value
            return val if val else None
    except Exception:
        pass
    return None


def _detect_patterns(ctrl):
    """检测控件支持的主要免坐标交互 Pattern（仅对命中的目标控件做，避免拖慢遍历）。"""
    pats = []
    for pid, label in (
        (auto.PatternId.InvokePattern, "invoke"),
        (auto.PatternId.SelectionItemPattern, "select"),
        (auto.PatternId.TogglePattern, "toggle"),
        (auto.PatternId.ValuePattern, "value"),
        (auto.PatternId.ExpandCollapsePattern, "expand"),
    ):
        try:
            if ctrl.GetPattern(pid):
                pats.append(label)
        except Exception:
            pass
    return pats


def _summary(ctrl, depth=0):
    try:
        enabled = bool(ctrl.IsEnabled)
    except Exception:
        enabled = True
    try:
        auto_id = (ctrl.AutomationId or "")[:60]
    except Exception:
        auto_id = ""
    return {
        "role": _safe_role(ctrl),
        "name": _safe_name(ctrl)[:60],
        "value": _safe_value(ctrl),
        "enabled": enabled,
        "rect": _safe_rect(ctrl),
        "auto_id": auto_id,
        "depth": depth,
    }


def _walk(ctrl, depth, max_depth, out, query=None):
    if len(out) >= _MAX_TREE_NODES or depth > max_depth:
        return
    # query 过滤模式下先做轻量 Name/Role 检查，命中再读取完整 COM 属性（避免每个节点调 ValuePattern）
    if query is None:
        out.append(_summary(ctrl, depth))
    else:
        q = query.lower()
        name = _safe_name(ctrl)
        role = _safe_role(ctrl)
        if q in name.lower() or q in role.lower():
            out.append(_summary(ctrl, depth))
    try:
        child = ctrl.GetFirstChildControl()
    except Exception:
        return
    while child is not None and len(out) < _MAX_TREE_NODES:
        _walk(child, depth + 1, max_depth, out, query)
        try:
            child = child.GetNextSiblingControl()
        except Exception:
            break


def Tree(window, depth=8, query=None):
    """枚举控件树（≤300 节点）。"""
    out = []
    _walk(_root(window), 0, depth, out, query)
    return out


def Snapshot(
    window,
    depth: int = 10,
    query: str | None = None,
    interactive_only: bool = True,
    include_offscreen: bool = False,
    max_nodes: int = 120,
    max_visits: int = 1500,
):
    """生成面向 Agent 的高密度交互控件快照。

    相比 Tree()：
    - 过滤 IsOffscreen 和 0 尺寸隐藏控件，防止 300 额度被不可见节点占满；
    - 剪枝纯布局容器（无名无值 Pane/Group），信息密度大幅提高；
    - 坐标直接转换为客户区相对 bbox `[x1, y1, x2, y2]` 与中心 `[cx, cy]`；
    - 返回 `(items, live_controls)`，供常驻 Worker 绑定 `@c1/@c2...` 引用实现免坐标点击。
    """
    hwnd, root = _resolve_root(window)
    ox, oy = (0, 0)
    cw, ch = (0, 0)
    if hwnd and ljqCtrl:
        try:
            ox, oy = ljqCtrl.ClientOrigin(hwnd)
            cw, ch = ljqCtrl.ClientSize(hwnd)
        except Exception:
            pass
    q = query.lower().strip() if query else None
    items = []
    live_controls = []
    visited = 0

    def visit(ctrl, d):
        nonlocal visited
        if len(items) >= max_nodes or d > depth or visited >= max_visits:
            return
        visited += 1
        if d > 0:
            role = _safe_role(ctrl)
            is_interactive = role in _INTERACTIVE_ROLES
            name = _safe_name(ctrl).strip()
            offscreen = _safe_offscreen(ctrl)
            if offscreen and not include_offscreen:
                # 屏幕外整个子树（如隐藏 Tab 页）通常也不可见，直接剪枝提速
                return
            rect = _safe_rect(ctrl)
            w = rect[2] - rect[0]
            h = rect[3] - rect[1]
            visible_box = w > 1 and h > 1
            include = False
            if visible_box:
                if interactive_only:
                    # 保留交互控件 + 带文字的非容器标签（方便语义定位）
                    include = is_interactive or (role == "TextControl" and bool(name) and len(name) <= 80)
                else:
                    include = (role not in _CONTAINER_ROLES) or bool(name)
            if include and q is not None:
                try:
                    auto_id_low = (ctrl.AutomationId or "").lower()
                except Exception:
                    auto_id_low = ""
                if q not in name.lower() and q not in role.lower() and q not in auto_id_low:
                    include = False
            if include:
                c_rect = [rect[0] - ox, rect[1] - oy, rect[2] - ox, rect[3] - oy]
                cx = (c_rect[0] + c_rect[2]) // 2
                cy = (c_rect[1] + c_rect[3]) // 2
                # 若已知客户区尺寸，过滤明显完全落在客户区外的节点（如标题栏以外的越界节点）
                in_view = True
                if cw > 0 and ch > 0 and not include_offscreen:
                    in_view = (c_rect[2] > 0 and c_rect[3] > 0 and c_rect[0] < cw and c_rect[1] < ch)
                if in_view:
                    val = _safe_value(ctrl) if role in ("EditControl", "ComboBoxControl", "DocumentControl", "SliderControl", "SpinnerControl") else None
                    try:
                        enabled = bool(ctrl.IsEnabled)
                    except Exception:
                        enabled = True
                    try:
                        auto_id = (ctrl.AutomationId or "")[:60]
                    except Exception:
                        auto_id = ""
                    items.append({
                        "role": role.removesuffix("Control"),
                        "name": name[:80],
                        "value": str(val)[:80] if val else None,
                        "enabled": enabled,
                        "interactive": is_interactive,
                        "rect": c_rect,
                        "center": [cx, cy],
                        "screen_rect": rect,
                        "auto_id": auto_id,
                        "depth": d,
                    })
                    live_controls.append(ctrl)
        try:
            child = ctrl.GetFirstChildControl()
        except Exception:
            return
        while child is not None and len(items) < max_nodes and visited < max_visits:
            visit(child, d + 1)
            try:
                child = child.GetNextSiblingControl()
            except Exception:
                break

    visit(root, 0)
    return {"hwnd": hwnd, "client_origin": [ox, oy], "client_size": [cw, ch], "visited": visited, "items": items}, live_controls


def Find(window, name=None, control_type=None, depth=12, exact=False):
    """按名称子串/控件类型查找控件，返回摘要列表（≤20 条）。"""
    results = []

    def visit(ctrl, d):
        if len(results) >= _MAX_FIND_RESULTS or d > depth:
            return
        if name is not None or control_type is not None:
            if d > 0 and _name_matches(ctrl, name, exact) and _type_matches(ctrl, control_type):
                results.append(_summary(ctrl, d))
        try:
            child = ctrl.GetFirstChildControl()
        except Exception:
            return
        while child is not None and len(results) < _MAX_FIND_RESULTS:
            visit(child, d + 1)
            try:
                child = child.GetNextSiblingControl()
            except Exception:
                break

    visit(_root(window), 0)
    return results


def _locate_with_hwnd(window, name=None, control_type=None, index=0, exact=False, depth=12):
    """单遍遍历定位活控件，返回 (hwnd, ctrl)（修复旧版重复遍历两遍且漏传 exact 的 Bug）。"""
    hwnd, root = _resolve_root(window)
    matches = []

    def visit(ctrl, d):
        if len(matches) > index or d > depth:
            return
        if d > 0 and _name_matches(ctrl, name, exact) and _type_matches(ctrl, control_type):
            matches.append(ctrl)
        try:
            child = ctrl.GetFirstChildControl()
        except Exception:
            return
        while child is not None and len(matches) <= index:
            visit(child, d + 1)
            try:
                child = child.GetNextSiblingControl()
            except Exception:
                break

    visit(root, 0)
    if not matches:
        raise RuntimeError(f"未找到控件: name={name!r} type={control_type!r} exact={exact}（先 Tree/Snapshot 看结构）")
    if index >= len(matches):
        raise RuntimeError(f"控件索引越界: index={index}，共找到 {len(matches)} 条")
    return hwnd, matches[index]


def _locate(window, name=None, control_type=None, index=0, exact=False):
    return _locate_with_hwnd(window, name=name, control_type=control_type, index=index, exact=exact)[1]


def ClickControl(ctrl, hwnd=None, button: str = "left", double: bool = False, modifiers=None, fast_check: bool = False):
    """对活控件执行操作：左键单击优先 UIA Invoke/Select/Toggle/ExpandCollapse，其余或无模式时安全回退坐标点击。"""
    btn = str(button or "left").lower()
    if btn == "left" and not double and not modifiers:
        for pattern, label in (
            (auto.PatternId.InvokePattern, "Invoke"),
            (auto.PatternId.SelectionItemPattern, "Select"),
            (auto.PatternId.TogglePattern, "Toggle"),
            (auto.PatternId.ExpandCollapsePattern, "ExpandCollapse"),
        ):
            try:
                p = ctrl.GetPattern(pattern)
            except Exception:
                p = None
            if p:
                try:
                    if pattern == auto.PatternId.TogglePattern:
                        p.Toggle()
                    elif pattern == auto.PatternId.SelectionItemPattern:
                        p.Select()
                    elif pattern == auto.PatternId.ExpandCollapsePattern:
                        state = getattr(p, "ExpandCollapseState", 0)
                        if state == 0:
                            p.Expand()
                        else:
                            p.Collapse()
                    else:
                        p.Invoke()
                    return {
                        "ok": True,
                        "mode": "uia_pattern",
                        "pattern": label,
                        "control": _safe_name(ctrl) or _safe_role(ctrl),
                    }
                except Exception:
                    # Pattern 失败则平滑回退到真实鼠标点击
                    break

    if not ljqCtrl:
        raise RuntimeError("控件无可用 UIA Pattern，且 ljqCtrl 不可用无法坐标回退")
    rect = _safe_rect(ctrl)
    if rect[2] <= rect[0] or rect[3] <= rect[1]:
        raise RuntimeError(f"控件无有效屏幕矩形，无法坐标回退: {_safe_name(ctrl)!r}")
    cx, cy = (rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2
    if hwnd is not None:
        ljqCtrl.Activate(hwnd)
    report = ljqCtrl.Click(cx, cy, hwnd=hwnd, button=btn, double=double, modifiers=modifiers, fast_check=fast_check)
    report["mode"] = "coordinate_fallback"
    report["control"] = _safe_name(ctrl) or _safe_role(ctrl)
    return report


def ClickEl(window, name=None, control_type=None, index=0, exact=False):
    """免坐标点击：Invoke/Select/Toggle/ExpandCollapse 模式优先，无模式回退带命中守卫的坐标点击。"""
    hwnd, ctrl = _locate_with_hwnd(window, name=name, control_type=control_type, index=index, exact=exact)
    res = ClickControl(ctrl, hwnd=hwnd)
    if res.get("mode") == "uia_pattern":
        return f"UIA {res['pattern']}: {res['control']}"
    if not res.get("ok"):
        raise RuntimeError(res.get("error") or "坐标回退点击被拒绝")
    sx, sy = res["screen"]
    return f"坐标回退点击 ({sx}, {sy}): {res['control']}"


def SetTextControl(ctrl, text: str):
    """对活控件直接写入文本（ValuePattern），失败返回 False。"""
    try:
        p = ctrl.GetPattern(auto.PatternId.ValuePattern)
        if p:
            p.SetValue(str(text))
            return True
    except Exception:
        pass
    return False


def SetTextEl(window, text, name=None, control_type="Edit", exact=False, index=0):
    """ValuePattern.SetValue 写文本（比键入快且不抢输入法焦点）。"""
    ctrl = _locate(window, name=name, control_type=control_type, index=index, exact=exact)
    p = ctrl.GetPattern(auto.PatternId.ValuePattern)
    if not p:
        raise RuntimeError(f"控件不支持 ValuePattern: {_safe_role(ctrl)} {_safe_name(ctrl)!r}")
    p.SetValue(str(text))
    return f"已写入 {len(str(text))} 字符"


def GetValue(window, name=None, control_type=None, index=0, exact=False):
    """读控件当前值（ValuePattern → LegacyIAccessible.Value → Description/Name 逐级回退）。"""
    ctrl = _locate(window, name=name, control_type=control_type, index=index, exact=exact)
    p = ctrl.GetPattern(auto.PatternId.ValuePattern)
    if p:
        return p.Value
    legacy = ctrl.GetPattern(auto.PatternId.LegacyIAccessiblePattern)
    if legacy:
        return legacy.Value or legacy.Description or legacy.DefaultAction or _safe_name(ctrl)
    return _safe_name(ctrl)


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description="UIA 控件树探测/操作")
    ap.add_argument("window", help="窗口标题子串或 hwnd")
    ap.add_argument("--tree", action="store_true", help="枚举控件树")
    ap.add_argument("--snapshot", action="store_true", help="交互控件精简快照")
    ap.add_argument("--find", metavar="NAME", help="按名称子串查找")
    ap.add_argument("--click", metavar="NAME", help="免坐标点击指定控件")
    ap.add_argument("--settext", metavar="TEXT", help="向 Edit 控件写文本")
    ap.add_argument("--getvalue", metavar="NAME", help="读控件值")
    ap.add_argument("--name", metavar="NAME", default=None, help="配合 --settext/--click 指定控件名")
    ap.add_argument("--type", metavar="TYPE", default=None, help="控件类型过滤（如 Edit/Button）")
    ap.add_argument("--exact", action="store_true", help="精确匹配名称")
    ap.add_argument("--depth", type=int, default=8)
    ap.add_argument("--index", type=int, default=0)
    a = ap.parse_args()
    if a.snapshot:
        snap, _ = Snapshot(a.window, depth=a.depth, query=a.name)
        print(json.dumps(snap, ensure_ascii=False, indent=1))
    elif a.tree:
        print(json.dumps(Tree(a.window, depth=a.depth, query=a.name), ensure_ascii=False, indent=1))
    elif a.find:
        print(json.dumps(Find(a.window, name=a.find, control_type=a.type, exact=a.exact), ensure_ascii=False, indent=1))
    elif a.click:
        print(ClickEl(a.window, name=a.click, control_type=a.type, index=a.index, exact=a.exact))
    elif a.settext is not None:
        print(SetTextEl(a.window, a.settext, name=a.name, control_type=a.type or "Edit", exact=a.exact, index=a.index))
    elif a.getvalue:
        print(GetValue(a.window, name=a.getvalue, control_type=a.type, index=a.index, exact=a.exact))
    else:
        rows = Tree(a.window, depth=4)
        print(json.dumps(rows[:40], ensure_ascii=False, indent=1))
