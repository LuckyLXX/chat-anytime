using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace PiDesktop.Helper
{
    internal sealed class HeldInputEntry
    {
        public string Key;
        public bool IsKeyboard;
        public bool IsSystem;
        public IntPtr Hwnd;
        public Action Release;
    }

    /// <summary>
    /// Tracks explicitly held keys and mouse buttons across calls and guarantees reverse-order release
    /// on error, cancel, explicit release_inputs, or helper shutdown.
    /// </summary>
    internal sealed class HeldInputTracker
    {
        private readonly object _lock = new object();
        private readonly List<HeldInputEntry> _held = new List<HeldInputEntry>();

        public void RecordDown(string key, bool isKeyboard, bool isSystem, IntPtr hwnd, Action release)
        {
            lock (_lock)
            {
                _held.RemoveAll(h => h.Key == key && h.IsKeyboard == isKeyboard && h.IsSystem == isSystem && h.Hwnd == hwnd);
                _held.Add(new HeldInputEntry
                {
                    Key = key, IsKeyboard = isKeyboard, IsSystem = isSystem, Hwnd = hwnd, Release = release
                });
            }
        }

        public void RecordUp(string key, bool isKeyboard, bool isSystem, IntPtr hwnd)
        {
            lock (_lock)
            {
                _held.RemoveAll(h => h.Key == key && h.IsKeyboard == isKeyboard && h.IsSystem == isSystem && h.Hwnd == hwnd);
            }
        }

        public List<Dictionary<string, object>> Snapshot()
        {
            lock (_lock)
            {
                return _held.Select(h => new Dictionary<string, object>
                {
                    { "key", h.Key },
                    { "kind", h.IsKeyboard ? "keyboard" : "mouse" },
                    { "systemInput", h.IsSystem },
                    { "hwnd", h.Hwnd.ToInt64() }
                }).ToList();
            }
        }

        public int ReleaseAll()
        {
            List<HeldInputEntry> copy;
            lock (_lock)
            {
                copy = new List<HeldInputEntry>(_held);
                _held.Clear();
            }
            int released = 0;
            for (int i = copy.Count - 1; i >= 0; i--)
            {
                try
                {
                    copy[i].Release();
                    released++;
                }
                catch { }
            }
            return released;
        }
    }

    /// <summary>
    /// Four-level disruption input engine:
    /// - Level 4 (Background): UIA Patterns (via AccessibilityEngine) + PostMessage mouse/char (no focus steal, no cursor hijack).
    /// - Level 3 (Show): SW_SHOWNOACTIVATE background un-minimize.
    /// - Level 2 (Activate): SetForegroundWindow (with InputGap).
    /// - Level 1 (SystemInput): Tagged SendInput mouse/keyboard + Unicode injection + smart clipboard paste + HitGuard + HeldInputTracker.
    /// </summary>
    internal sealed class InputEngine
    {
        private static readonly HashSet<ushort> ExtendedVks = new HashSet<ushort>
        {
            0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
            0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0xA3, 0xA5
        };

        private static readonly Dictionary<string, ushort> VkMap = BuildVkMap();
        private readonly ActivityMonitor _activity;
        public HeldInputTracker Held { get; private set; }

        public InputEngine(ActivityMonitor activity)
        {
            _activity = activity;
            Held = new HeldInputTracker();
        }

        private static Dictionary<string, ushort> BuildVkMap()
        {
            var m = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
            {
                { "backspace", 0x08 }, { "tab", 0x09 }, { "clear", 0x0C },
                { "enter", 0x0D }, { "return", 0x0D },
                { "shift", 0x10 }, { "ctrl", 0x11 }, { "control", 0x11 },
                { "alt", 0x12 }, { "option", 0x12 }, { "pause", 0x13 },
                { "capslock", 0x14 }, { "caps_lock", 0x14 },
                { "esc", 0x1B }, { "escape", 0x1B }, { "space", 0x20 },
                { "pageup", 0x21 }, { "page_up", 0x21 }, { "pgup", 0x21 },
                { "pagedown", 0x22 }, { "page_down", 0x22 }, { "pgdn", 0x22 },
                { "end", 0x23 }, { "home", 0x24 },
                { "left", 0x25 }, { "arrowleft", 0x25 }, { "left_arrow", 0x25 },
                { "up", 0x26 }, { "arrowup", 0x26 }, { "up_arrow", 0x26 },
                { "right", 0x27 }, { "arrowright", 0x27 }, { "right_arrow", 0x27 },
                { "down", 0x28 }, { "arrowdown", 0x28 }, { "down_arrow", 0x28 },
                { "printscreen", 0x2C }, { "print_screen", 0x2C }, { "prtsc", 0x2C },
                { "ins", 0x2D }, { "insert", 0x2D }, { "del", 0x2E }, { "delete", 0x2E },
                { "win", 0x5B }, { "windows", 0x5B }, { "meta", 0x5B }, { "cmd", 0x5B }, { "lwin", 0x5B }, { "rwin", 0x5C },
                { "numlock", 0x90 }, { "scrolllock", 0x91 },
                { "+", 0xBB }, { "=", 0xBB }, { "plus", 0xBB }, { "equal", 0xBB },
                { ",", 0xBC }, { "comma", 0xBC },
                { "-", 0xBD }, { "minus", 0xBD },
                { ".", 0xBE }, { "period", 0xBE }, { "dot", 0xBE },
                { "/", 0xBF }, { "slash", 0xBF },
                { "`", 0xC0 }, { "grave", 0xC0 }, { "backtick", 0xC0 },
                { ";", 0xBA }, { "semicolon", 0xBA },
                { "[", 0xDB }, { "lbracket", 0xDB },
                { "\\", 0xDC }, { "backslash", 0xDC },
                { "]", 0xDD }, { "rbracket", 0xDD },
                { "'", 0xDE }, { "quote", 0xDE }
            };
            for (char c = '0'; c <= '9'; c++) m[c.ToString()] = (ushort)c;
            for (char c = 'a'; c <= 'z'; c++) m[c.ToString()] = (ushort)char.ToUpperInvariant(c);
            for (int f = 1; f <= 24; f++) m["f" + f] = (ushort)(0x6F + f);
            return m;
        }

        private static Win32.INPUT MakeKey(ushort vk, bool keyUp)
        {
            uint flags = 0;
            if (ExtendedVks.Contains(vk)) flags |= Win32.KEYEVENTF_EXTENDEDKEY;
            if (keyUp) flags |= Win32.KEYEVENTF_KEYUP;
            uint scan = Win32.MapVirtualKeyEx(vk, 0, IntPtr.Zero);
            return new Win32.INPUT
            {
                type = Win32.INPUT_KEYBOARD,
                u = new Win32.INPUTUNION
                {
                    ki = new Win32.KEYBDINPUT
                    {
                        wVk = vk, wScan = (ushort)scan, dwFlags = flags,
                        dwExtraInfo = new UIntPtr(ActivityMonitor.AgentInputTag)
                    }
                }
            };
        }

        private static Win32.INPUT MakeMouse(uint flags, int dx = 0, int dy = 0, uint mouseData = 0)
        {
            return new Win32.INPUT
            {
                type = Win32.INPUT_MOUSE,
                u = new Win32.INPUTUNION
                {
                    mi = new Win32.MOUSEINPUT
                    {
                        dx = dx, dy = dy, mouseData = mouseData, dwFlags = flags,
                        dwExtraInfo = new UIntPtr(ActivityMonitor.AgentInputTag)
                    }
                }
            };
        }

        private static Win32.INPUT MakeMouseMoveAbsolute(int screenX, int screenY)
        {
            int vl = Win32.GetSystemMetrics(Win32.SM_XVIRTUALSCREEN);
            int vt = Win32.GetSystemMetrics(Win32.SM_YVIRTUALSCREEN);
            int vw = Win32.GetSystemMetrics(Win32.SM_CXVIRTUALSCREEN);
            int vh = Win32.GetSystemMetrics(Win32.SM_CYVIRTUALSCREEN);
            if (vw <= 1 || vh <= 1) throw new HelperFailure("SESSION_LOCKED", "虚拟桌面不可用（可能已锁屏）");
            int ax = (int)Math.Round((screenX - vl) * 65535.0 / (vw - 1));
            int ay = (int)Math.Round((screenY - vt) * 65535.0 / (vh - 1));
            return MakeMouse(Win32.MOUSEEVENTF_MOVE | Win32.MOUSEEVENTF_ABSOLUTE | Win32.MOUSEEVENTF_VIRTUALDESK, ax, ay);
        }

        private static void SendAll(Win32.INPUT[] inputs)
        {
            if (inputs == null || inputs.Length == 0) return;
            uint sent = Win32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Win32.INPUT)));
            if (sent == 0)
            {
                throw new HelperFailure("INPUT_BLOCKED", "Windows 拒绝了系统键鼠注入（目标进程可能以管理员权限运行或桌面已锁定）。");
            }
        }

        public static List<string> ParseKeyChord(string raw, string[] extraModifiers)
        {
            var keys = new List<string>();
            if (extraModifiers != null)
            {
                foreach (var m in extraModifiers)
                {
                    string tm = (m ?? "").Trim().ToLowerInvariant();
                    if (!string.IsNullOrEmpty(tm)) keys.Add(tm);
                }
            }
            string s = (raw ?? "").Trim().ToLowerInvariant();
            if (s == "+") { keys.Add("+"); return keys; }
            if (s.Length > 0)
            {
                int i = 0;
                var buf = new System.Text.StringBuilder();
                while (i < s.Length)
                {
                    char c = s[i];
                    if (c == '+')
                    {
                        if (buf.Length > 0)
                        {
                            keys.Add(buf.ToString().Trim());
                            buf.Clear();
                            if (i + 1 == s.Length - 1 && s[i + 1] == '+')
                            {
                                keys.Add("+");
                                break;
                            }
                        }
                        else keys.Add("+");
                    }
                    else buf.Append(c);
                    i++;
                }
                if (buf.Length > 0) keys.Add(buf.ToString().Trim());
            }
            return keys.Where(k => !string.IsNullOrEmpty(k)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        private static ushort ResolveVk(string name)
        {
            ushort vk;
            if (VkMap.TryGetValue(name, out vk)) return vk;
            throw new HelperFailure("INVALID_ARGUMENT", "未知按键名: " + name);
        }

        private static void RequireHitTarget(IntPtr hwnd, int screenX, int screenY, string actionLabel)
        {
            if (!Win32.IsWindow(hwnd) || !Win32.IsWindowVisible(hwnd))
            {
                throw new HelperFailure(
                    "WINDOW_CHANGED",
                    string.Format("未{0}：目标窗口 (hwnd={1}) 已关闭或隐藏，已拒绝穿透点击背后窗口——请重新 computer_observe 主窗口。",
                        actionLabel, hwnd.ToInt64()));
            }
            IntPtr hit = Win32.WindowAt(screenX, screenY);
            bool isPopup = Win32.IsOwnedOrPopupWindow(hwnd);
            // If targeting a specific owned popup (e.g. search dropdown), NEVER allow click-through onto
            // a different window of the same PID (like the main chat list behind it!) if the popup moved/closed.
            bool ok = isPopup
                ? (hit == hwnd || Win32.IsChild(hwnd, hit))
                : Win32.SameApp(hit, hwnd);
            if (!ok)
            {
                string hitTitle = Win32.SafeWindowTitle(hit);
                throw new HelperFailure(
                    isPopup ? "WINDOW_CHANGED" : "WINDOW_OBSCURED",
                    string.Format("未{0}：屏幕坐标 ({1}, {2}) 顶层窗口是「{3}」(hwnd={4})，不是目标窗口「{5}」(hwnd={6})——{7}。请先重新 computer_observe 确认。",
                        actionLabel, screenX, screenY, hitTitle, hit.ToInt64(), Win32.SafeWindowTitle(hwnd), hwnd.ToInt64(),
                        isPopup ? "目标浮层已关闭或位置偏移，已阻止穿透点击背后主窗" : "可能被其他窗口遮挡或坐标偏移"),
                    new Dictionary<string, object>
                    {
                        { "hitHwnd", hit.ToInt64() },
                        { "hitTitle", hitTitle },
                        { "screen", new int[] { screenX, screenY } }
                    });
            }
        }

        private static void RequireForeground(IntPtr hwnd, string actionLabel)
        {
            IntPtr fg = Win32.GetForegroundWindow();
            if (fg != hwnd && !Win32.SameApp(fg, hwnd))
            {
                throw new HelperFailure(
                    "FOREGROUND_REQUIRED",
                    string.Format("未{0}：当前前台是「{1}」(hwnd={2})，不是目标窗口「{3}」(hwnd={4})。请先激活目标窗口或改用后台 UIA 动作。",
                        actionLabel, Win32.SafeWindowTitle(fg), fg.ToInt64(), Win32.SafeWindowTitle(hwnd), hwnd.ToInt64()),
                    new Dictionary<string, object>
                    {
                        { "fgHwnd", fg.ToInt64() },
                        { "fgTitle", Win32.SafeWindowTitle(fg) }
                    });
            }
        }

        private static IntPtr ResolvePopupOrChildRecipient(IntPtr rootHwnd, WindowGeometry geom, int screenX, int screenY)
        {
            // Check visible same-process owned popups (e.g. WeChat emoji panel, context menus) in top-to-bottom Z-order first
            try
            {
                var popups = Win32.FindOwnedPopups(rootHwnd, geom);
                for (int i = popups.Count - 1; i >= 0; i--)
                {
                    var r = popups[i].Rect;
                    if (screenX >= r.Left && screenX < r.Right && screenY >= r.Top && screenY < r.Bottom)
                    {
                        return ResolveChildRecipient(popups[i].Hwnd, screenX, screenY);
                    }
                }
            }
            catch { }
            return ResolveChildRecipient(rootHwnd, screenX, screenY);
        }

        private static IntPtr ResolveChildRecipient(IntPtr rootHwnd, int screenX, int screenY)
        {
            IntPtr cur = rootHwnd;
            for (int depth = 0; depth < 16; depth++)
            {
                var pt = new Win32.POINT { X = screenX, Y = screenY };
                if (!Win32.ScreenToClient(cur, ref pt)) return cur;
                IntPtr child = Win32.ChildWindowFromPointEx(cur, pt, Win32.CWP_SKIPINVISIBLE | Win32.CWP_SKIPDISABLED | Win32.CWP_SKIPTRANSPARENT);
                if (child == IntPtr.Zero || child == cur) return cur;
                cur = child;
            }
            return cur;
        }

        private static IntPtr MakeLParamForRecipient(IntPtr recipient, int screenX, int screenY)
        {
            var pt = new Win32.POINT { X = screenX, Y = screenY };
            if (!Win32.ScreenToClient(recipient, ref pt))
                throw new HelperFailure("WINDOW_CHANGED", "无法将屏幕坐标换算到目标控件客户区");
            uint winDpi = Win32.GetWindowDpiSafe(recipient);
            uint monDpi = Win32.GetMonitorDpiSafe(recipient);
            if (monDpi > 0 && winDpi > 0 && monDpi != winDpi)
            {
                pt.X = (int)Math.Round(pt.X * (double)winDpi / monDpi);
                pt.Y = (int)Math.Round(pt.Y * (double)winDpi / monDpi);
            }
            int packed = (pt.Y << 16) | (pt.X & 0xFFFF);
            return new IntPtr(packed);
        }

        /// <summary>
        /// Level 4 background click via PostMessage (zero focus steal, zero cursor hijack)
        /// OR Level 1 system click via SendInput when systemInput=true.
        /// </summary>
        public Dictionary<string, object> Click(
            IntPtr hwnd,
            WindowGeometry geom,
            int clientX,
            int clientY,
            string button,
            int clickCount,
            string[] modifiers,
            int holdMs,
            bool systemInput)
        {
            string btn = (button ?? "left").Trim().ToLowerInvariant();
            int count = Math.Max(1, Math.Min(3, clickCount <= 0 ? 1 : clickCount));
            int screenX = geom.ClientLeft + clientX;
            int screenY = geom.ClientTop + clientY;

            if (!systemInput)
            {
                // Level 4: Window-directed PostMessage (routes to owned popup if coordinates land inside an open popup/menu)
                IntPtr recipient = ResolvePopupOrChildRecipient(hwnd, geom, screenX, screenY);
                IntPtr lParam = MakeLParamForRecipient(recipient, screenX, screenY);
                uint mask = btn == "right" ? Win32.MK_RBUTTON : (btn == "middle" ? Win32.MK_MBUTTON : Win32.MK_LBUTTON);
                uint msgDown = btn == "right" ? Win32.WM_RBUTTONDOWN : (btn == "middle" ? Win32.WM_MBUTTONDOWN : Win32.WM_LBUTTONDOWN);
                uint msgUp = btn == "right" ? Win32.WM_RBUTTONUP : (btn == "middle" ? Win32.WM_MBUTTONUP : Win32.WM_LBUTTONUP);
                uint msgDbl = btn == "right" ? Win32.WM_RBUTTONDBLCLK : (btn == "middle" ? Win32.WM_MBUTTONDBLCLK : Win32.WM_LBUTTONDBLCLK);

                uint modMask = 0;
                if (modifiers != null)
                {
                    foreach (var m in modifiers)
                    {
                        string lm = (m ?? "").ToLowerInvariant();
                        if (lm == "ctrl" || lm == "control") modMask |= Win32.MK_CONTROL;
                        if (lm == "shift") modMask |= Win32.MK_SHIFT;
                    }
                }

                bool supportDbl = (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE).ToInt64() & Win32.CS_DBLCLKS) != 0;
                IntPtr fgBefore = Win32.GetForegroundWindow();
                Win32.PostMessage(recipient, Win32.WM_MOUSEMOVE, new UIntPtr(modMask), lParam);
                for (int i = 0; i < count; i++)
                {
                    uint downMsg = (i % 2 == 1 && supportDbl) ? msgDbl : msgDown;
                    Win32.PostMessage(recipient, downMsg, new UIntPtr(mask | modMask), lParam);
                    if (holdMs > 0) Thread.Sleep(Math.Min(5000, holdMs));
                    else Thread.Sleep(15);
                    Win32.PostMessage(recipient, msgUp, new UIntPtr(modMask), lParam);
                    if (i + 1 < count) Thread.Sleep(35);
                }
                Win32.WaitQueueIdle(recipient, 200);
                IntPtr fgAfter = Win32.GetForegroundWindow();
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "mode", "window_message" },
                    { "disruptionLevel", 4 },
                    { "button", btn },
                    { "clickCount", count },
                    { "client", new int[] { clientX, clientY } },
                    { "screen", new int[] { screenX, screenY } },
                    { "foregroundChanged", fgBefore != fgAfter },
                    { "hint", "已通过后台窗口消息投递（未抢焦点、未动鼠标）。若目标为 UWP/WPF/WinUI 且无响应，请优先使用 UIA invoke/pattern，或显式传 systemInput=true。" }
                };
            }

            // Level 1: System SendInput (honors InputGap + Activate + HitGuard)
            _activity.WaitForInputGap(500, 2000, keyboardOnly: false, actionLabel: "点击");
            if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                RequireForeground(hwnd, "点击");
            Thread.Sleep(20);
            RequireHitTarget(hwnd, screenX, screenY, "点击");

            uint downFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTDOWN : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEDOWN : Win32.MOUSEEVENTF_LEFTDOWN);
            uint upFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTUP : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEUP : Win32.MOUSEEVENTF_LEFTUP);
            var modVks = (modifiers ?? new string[0]).Select(m => ResolveVk(m)).Distinct().ToList();

            var pressedMods = new List<ushort>();
            bool buttonDown = false;
            try
            {
                foreach (var vk in modVks)
                {
                    SendAll(new[] { MakeKey(vk, false) });
                    pressedMods.Add(vk);
                }
                SendAll(new[] { MakeMouseMoveAbsolute(screenX, screenY) });
                Thread.Sleep(12);
                for (int i = 0; i < count; i++)
                {
                    SendAll(new[] { MakeMouse(downFlag) });
                    buttonDown = true;
                    Thread.Sleep(holdMs > 0 ? Math.Min(5000, holdMs) : 18);
                    SendAll(new[] { MakeMouse(upFlag) });
                    buttonDown = false;
                    if (i + 1 < count) Thread.Sleep(25);
                }
            }
            finally
            {
                if (buttonDown) { try { SendAll(new[] { MakeMouse(upFlag) }); } catch { } }
                for (int i = pressedMods.Count - 1; i >= 0; i--)
                {
                    try { SendAll(new[] { MakeKey(pressedMods[i], true) }); } catch { }
                }
            }
            Thread.Sleep(35);
            IntPtr fgNow = Win32.GetForegroundWindow();
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "mode", "system_input" },
                { "disruptionLevel", 1 },
                { "button", btn },
                { "clickCount", count },
                { "client", new int[] { clientX, clientY } },
                { "screen", new int[] { screenX, screenY } },
                { "fgOk", fgNow == hwnd || Win32.SameApp(fgNow, hwnd) },
                { "fgTitle", Win32.SafeWindowTitle(fgNow) }
            };
        }

        public Dictionary<string, object> Hover(IntPtr hwnd, WindowGeometry geom, int clientX, int clientY, bool systemInput)
        {
            int screenX = geom.ClientLeft + clientX;
            int screenY = geom.ClientTop + clientY;
            if (!systemInput)
            {
                IntPtr recipient = ResolvePopupOrChildRecipient(hwnd, geom, screenX, screenY);
                IntPtr lParam = MakeLParamForRecipient(recipient, screenX, screenY);
                Win32.PostMessage(recipient, Win32.WM_MOUSEMOVE, UIntPtr.Zero, lParam);
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "mode", "window_message" }, { "disruptionLevel", 4 },
                    { "client", new int[] { clientX, clientY } }, { "screen", new int[] { screenX, screenY } }
                };
            }
            _activity.WaitForInputGap(500, 2000, keyboardOnly: false, actionLabel: "悬停");
            if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                RequireForeground(hwnd, "悬停");
            RequireHitTarget(hwnd, screenX, screenY, "悬停");
            SendAll(new[] { MakeMouseMoveAbsolute(screenX, screenY) });
            Thread.Sleep(60);
            return new Dictionary<string, object>
            {
                { "ok", true }, { "mode", "system_input" }, { "disruptionLevel", 1 },
                { "client", new int[] { clientX, clientY } }, { "screen", new int[] { screenX, screenY } }
            };
        }

        public Dictionary<string, object> Scroll(IntPtr hwnd, WindowGeometry geom, int clientX, int clientY, string direction, int amount, bool systemInput)
        {
            string dir = (direction ?? "down").Trim().ToLowerInvariant();
            int steps = Math.Max(1, Math.Min(30, amount <= 0 ? 3 : amount));
            bool horiz = dir == "left" || dir == "right";
            int delta = (dir == "up" || dir == "right") ? steps : -steps;
            int screenX = geom.ClientLeft + clientX;
            int screenY = geom.ClientTop + clientY;

            if (!systemInput)
            {
                // Level 4: Background WM_MOUSEWHEEL / WM_MOUSEHWHEEL (zero focus steal, zero cursor hijack)
                IntPtr recipient = ResolvePopupOrChildRecipient(hwnd, geom, screenX, screenY);
                uint wParam = unchecked((uint)((delta * 120) << 16));
                // Per Win32 specification, WM_MOUSEWHEEL / WM_MOUSEHWHEEL lParam carries screen coordinates.
                IntPtr lParam = new IntPtr((screenY << 16) | (screenX & 0xFFFF));
                Win32.PostMessage(recipient, horiz ? Win32.WM_MOUSEHWHEEL : Win32.WM_MOUSEWHEEL, new UIntPtr(wParam), lParam);
                Win32.WaitQueueIdle(recipient, 180);
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "mode", "window_message" }, { "disruptionLevel", 4 },
                    { "direction", dir }, { "amount", steps },
                    { "client", new int[] { clientX, clientY } }, { "screen", new int[] { screenX, screenY } }
                };
            }

            _activity.WaitForInputGap(500, 2000, keyboardOnly: false, actionLabel: "滚动");
            if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                RequireForeground(hwnd, "滚动");
            Thread.Sleep(15);
            RequireHitTarget(hwnd, screenX, screenY, "滚动");

            SendAll(new[]
            {
                MakeMouseMoveAbsolute(screenX, screenY),
                MakeMouse(horiz ? Win32.MOUSEEVENTF_HWHEEL : Win32.MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)(delta * 120)))
            });
            Thread.Sleep(45);
            return new Dictionary<string, object>
            {
                { "ok", true }, { "mode", "system_input" }, { "disruptionLevel", 1 },
                { "direction", dir }, { "amount", steps },
                { "client", new int[] { clientX, clientY } }, { "screen", new int[] { screenX, screenY } }
            };
        }

        public Dictionary<string, object> Drag(
            IntPtr hwnd, WindowGeometry geom,
            int fromX, int fromY, int toX, int toY,
            string button, int durationMs, bool systemInput)
        {
            string btn = (button ?? "left").Trim().ToLowerInvariant();
            int sx1 = geom.ClientLeft + fromX, sy1 = geom.ClientTop + fromY;
            int sx2 = geom.ClientLeft + toX, sy2 = geom.ClientTop + toY;
            int dur = Math.Max(60, Math.Min(3000, durationMs <= 0 ? 200 : durationMs));
            int steps = Math.Max(6, Math.Min(40, dur / 16));

            if (!systemInput)
            {
                IntPtr recipient = ResolvePopupOrChildRecipient(hwnd, geom, sx1, sy1);
                uint mask = btn == "right" ? Win32.MK_RBUTTON : (btn == "middle" ? Win32.MK_MBUTTON : Win32.MK_LBUTTON);
                uint msgDown = btn == "right" ? Win32.WM_RBUTTONDOWN : (btn == "middle" ? Win32.WM_MBUTTONDOWN : Win32.WM_LBUTTONDOWN);
                uint msgUp = btn == "right" ? Win32.WM_RBUTTONUP : (btn == "middle" ? Win32.WM_MBUTTONUP : Win32.WM_LBUTTONUP);
                Win32.PostMessage(recipient, Win32.WM_MOUSEMOVE, UIntPtr.Zero, MakeLParamForRecipient(recipient, sx1, sy1));
                Win32.PostMessage(recipient, msgDown, new UIntPtr(mask), MakeLParamForRecipient(recipient, sx1, sy1));
                for (int i = 1; i <= steps; i++)
                {
                    int nx = sx1 + (int)Math.Round((sx2 - sx1) * (i / (double)steps));
                    int ny = sy1 + (int)Math.Round((sy2 - sy1) * (i / (double)steps));
                    Win32.PostMessage(recipient, Win32.WM_MOUSEMOVE, new UIntPtr(mask), MakeLParamForRecipient(recipient, nx, ny));
                    Thread.Sleep(Math.Max(5, dur / steps));
                }
                Win32.PostMessage(recipient, msgUp, UIntPtr.Zero, MakeLParamForRecipient(recipient, sx2, sy2));
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "mode", "window_message" }, { "disruptionLevel", 4 },
                    { "from", new int[] { fromX, fromY } }, { "to", new int[] { toX, toY } }
                };
            }

            _activity.WaitForInputGap(500, 2000, keyboardOnly: false, actionLabel: "拖拽");
            if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                RequireForeground(hwnd, "拖拽");
            Thread.Sleep(20);
            RequireHitTarget(hwnd, sx1, sy1, "拖拽");

            uint downFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTDOWN : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEDOWN : Win32.MOUSEEVENTF_LEFTDOWN);
            uint upFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTUP : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEUP : Win32.MOUSEEVENTF_LEFTUP);
            SendAll(new[] { MakeMouseMoveAbsolute(sx1, sy1) });
            Thread.Sleep(15);
            SendAll(new[] { MakeMouse(downFlag) });
            try
            {
                for (int i = 1; i <= steps; i++)
                {
                    int nx = sx1 + (int)Math.Round((sx2 - sx1) * (i / (double)steps));
                    int ny = sy1 + (int)Math.Round((sy2 - sy1) * (i / (double)steps));
                    SendAll(new[] { MakeMouseMoveAbsolute(nx, ny) });
                    Thread.Sleep(Math.Max(5, dur / steps));
                }
            }
            finally
            {
                try { SendAll(new[] { MakeMouse(upFlag) }); } catch { }
            }
            Thread.Sleep(30);
            return new Dictionary<string, object>
            {
                { "ok", true }, { "mode", "system_input" }, { "disruptionLevel", 1 },
                { "from", new int[] { fromX, fromY } }, { "to", new int[] { toX, toY } }
            };
        }

        private static IntPtr ResolveKeyboardRecipient(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return IntPtr.Zero;
            uint dummyPid;
            uint tid = Win32.GetWindowThreadProcessId(hwnd, out dummyPid);
            if (tid != 0)
            {
                var gti = new Win32.GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(Win32.GUITHREADINFO)) };
                if (Win32.GetGUIThreadInfo(tid, ref gti) && gti.hwndFocus != IntPtr.Zero)
                {
                    if (gti.hwndFocus == hwnd || Win32.IsChild(hwnd, gti.hwndFocus))
                        return gti.hwndFocus;
                }
            }
            return hwnd;
        }

        private static void UpdateKeyboardStateByte(byte[] state, ushort vk, bool down)
        {
            if (vk < 256) state[vk] = (byte)(down ? (state[vk] | 0x80) : (state[vk] & 0x7F));
            if (vk == 0x10) state[0xA0] = (byte)(down ? (state[0xA0] | 0x80) : (state[0xA0] & 0x7F)); // VK_LSHIFT
            if (vk == 0x11) state[0xA2] = (byte)(down ? (state[0xA2] | 0x80) : (state[0xA2] & 0x7F)); // VK_LCONTROL
            if (vk == 0x12) state[0xA4] = (byte)(down ? (state[0xA4] | 0x80) : (state[0xA4] & 0x7F)); // VK_LMENU
        }

        private static void PostBackgroundKey(IntPtr recipient, ushort vk, bool down, IntPtr layout)
        {
            uint scan = Win32.MapVirtualKeyEx(vk, 0, layout);
            uint lParam = 1u | ((scan & 0xFFu) << 16);
            if (ExtendedVks.Contains(vk)) lParam |= 1u << 24;
            if (!down) lParam |= (1u << 30) | (1u << 31);
            Win32.PostMessage(recipient, down ? Win32.WM_KEYDOWN : Win32.WM_KEYUP, new UIntPtr(vk), new IntPtr(unchecked((int)lParam)));
        }

        public Dictionary<string, object> Press(IntPtr hwnd, string keyExpr, string[] modifiers, bool systemInput)
        {
            var keys = ParseKeyChord(keyExpr, modifiers);
            if (keys.Count == 0) throw new HelperFailure("INVALID_ARGUMENT", "按键名不能为空");
            var vks = keys.Select(ResolveVk).ToList();

            // Level 4: Background window-directed key / key-chord (NEVER steals foreground when systemInput=false)
            if (!systemInput && hwnd != IntPtr.Zero)
            {
                IntPtr recipient = ResolveKeyboardRecipient(hwnd);
                uint dummyPid;
                uint targetTid = Win32.GetWindowThreadProcessId(recipient, out dummyPid);
                IntPtr layout = targetTid != 0 ? Win32.GetKeyboardLayout(targetTid) : IntPtr.Zero;
                IntPtr fgBefore = Win32.GetForegroundWindow();

                if (vks.Count == 1)
                {
                    PostBackgroundKey(recipient, vks[0], true, layout);
                    Thread.Sleep(15);
                    PostBackgroundKey(recipient, vks[0], false, layout);
                    Win32.WaitQueueIdle(recipient, 180);
                }
                else
                {
                    uint curTid = Win32.GetCurrentThreadId();
                    bool attached = targetTid != 0 && curTid != targetTid && Win32.AttachThreadInput(curTid, targetTid, true);
                    byte[] savedState = new byte[256];
                    bool hasSaved = attached && Win32.GetKeyboardState(savedState);
                    try
                    {
                        byte[] workState = hasSaved ? (byte[])savedState.Clone() : null;
                        for (int i = 0; i < vks.Count; i++)
                        {
                            if (workState != null)
                            {
                                UpdateKeyboardStateByte(workState, vks[i], true);
                                Win32.SetKeyboardState(workState);
                            }
                            PostBackgroundKey(recipient, vks[i], true, layout);
                            Thread.Sleep(25);
                        }
                        for (int i = vks.Count - 1; i >= 0; i--)
                        {
                            if (workState != null)
                            {
                                UpdateKeyboardStateByte(workState, vks[i], false);
                                Win32.SetKeyboardState(workState);
                            }
                            PostBackgroundKey(recipient, vks[i], false, layout);
                            Thread.Sleep(15);
                        }
                        Win32.WaitQueueIdle(recipient, 180);
                    }
                    finally
                    {
                        if (hasSaved) { try { Win32.SetKeyboardState(savedState); } catch { } }
                        if (attached) { try { Win32.AttachThreadInput(curTid, targetTid, false); } catch { } }
                    }
                }
                IntPtr fgAfter = Win32.GetForegroundWindow();
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "mode", "window_message" }, { "disruptionLevel", 4 },
                    { "key", string.Join("+", keys) },
                    { "foregroundChanged", fgBefore != fgAfter }
                };
            }

            _activity.WaitForInputGap(500, 2000, keyboardOnly: true, actionLabel: "发送按键");
            if (hwnd != IntPtr.Zero)
            {
                if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                    RequireForeground(hwnd, "发送按键");
            }
            var downs = vks.Select(vk => MakeKey(vk, false)).ToArray();
            var ups = vks.AsEnumerable().Reverse().Select(vk => MakeKey(vk, true)).ToArray();
            SendAll(downs);
            try { Thread.Sleep(15); }
            finally { try { SendAll(ups); } catch { } }
            return new Dictionary<string, object>
            {
                { "ok", true }, { "mode", "system_input" }, { "disruptionLevel", 1 },
                { "key", string.Join("+", keys) },
                { "fgTitle", Win32.SafeWindowTitle(Win32.GetForegroundWindow()) }
            };
        }

        public Dictionary<string, object> KeyEvent(IntPtr hwnd, string keyName, string direction, bool systemInput)
        {
            bool down = string.Equals((direction ?? "").Trim(), "down", StringComparison.OrdinalIgnoreCase);
            bool up = string.Equals((direction ?? "").Trim(), "up", StringComparison.OrdinalIgnoreCase);
            if (!down && !up) throw new HelperFailure("INVALID_ARGUMENT", "direction 必须是 down 或 up");
            ushort vk = ResolveVk((keyName ?? "").Trim());

            if (!systemInput && hwnd != IntPtr.Zero)
            {
                IntPtr recipient = ResolveKeyboardRecipient(hwnd);
                PostBackgroundKey(recipient, vk, down, IntPtr.Zero);
                if (down)
                    Held.RecordDown(keyName, true, false, hwnd, () => PostBackgroundKey(recipient, vk, false, IntPtr.Zero));
                else
                    Held.RecordUp(keyName, true, false, hwnd);
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "mode", "window_message" }, { "disruptionLevel", 4 },
                    { "key", keyName }, { "direction", down ? "down" : "up" },
                    { "heldInputs", Held.Snapshot() }
                };
            }

            if (down)
            {
                _activity.WaitForInputGap(500, 2000, keyboardOnly: true, actionLabel: "按住按键");
                if (hwnd != IntPtr.Zero && !Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                    RequireForeground(hwnd, "按住按键");
            }
            SendAll(new[] { MakeKey(vk, !down) });
            if (down)
                Held.RecordDown(keyName, true, true, hwnd, () => SendAll(new[] { MakeKey(vk, true) }));
            else
                Held.RecordUp(keyName, true, true, hwnd);

            return new Dictionary<string, object>
            {
                { "ok", true }, { "mode", "system_input" }, { "disruptionLevel", 1 },
                { "key", keyName }, { "direction", down ? "down" : "up" },
                { "heldInputs", Held.Snapshot() }
            };
        }

        public Dictionary<string, object> MouseToggle(IntPtr hwnd, string button, string direction)
        {
            string btn = (button ?? "left").Trim().ToLowerInvariant();
            bool down = string.Equals((direction ?? "").Trim(), "down", StringComparison.OrdinalIgnoreCase);
            bool up = string.Equals((direction ?? "").Trim(), "up", StringComparison.OrdinalIgnoreCase);
            if (!down && !up) throw new HelperFailure("INVALID_ARGUMENT", "direction 必须是 down 或 up");
            uint downFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTDOWN : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEDOWN : Win32.MOUSEEVENTF_LEFTDOWN);
            uint upFlag = btn == "right" ? Win32.MOUSEEVENTF_RIGHTUP : (btn == "middle" ? Win32.MOUSEEVENTF_MIDDLEUP : Win32.MOUSEEVENTF_LEFTUP);
            if (down)
            {
                _activity.WaitForInputGap(500, 2000, keyboardOnly: false, actionLabel: "按住鼠标键");
                if (hwnd != IntPtr.Zero && !Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                    RequireForeground(hwnd, "按住鼠标键");
            }
            SendAll(new[] { MakeMouse(down ? downFlag : upFlag) });
            if (down)
                Held.RecordDown(btn, false, true, hwnd, () => SendAll(new[] { MakeMouse(upFlag) }));
            else
                Held.RecordUp(btn, false, true, hwnd);

            return new Dictionary<string, object>
            {
                { "ok", true }, { "button", btn }, { "direction", down ? "down" : "up" },
                { "heldInputs", Held.Snapshot() }
            };
        }

        public IntPtr ResolveRecipientAt(IntPtr hwnd, WindowGeometry geom, int clientX, int clientY)
        {
            return ResolvePopupOrChildRecipient(hwnd, geom, geom.ClientLeft + clientX, geom.ClientTop + clientY);
        }

        public Dictionary<string, object> TypeText(
            IntPtr hwnd,
            string text,
            string method,
            bool clear,
            string pressAfter,
            bool systemInput,
            IntPtr preferredRecipient)
        {
            string s = text ?? "";
            string mode = (method ?? "auto").Trim().ToLowerInvariant();

            if (!systemInput && hwnd != IntPtr.Zero)
            {
                // Level 4: Background WM_CHAR character delivery (zero focus steal, zero cursor hijack, zero clipboard mutation)
                IntPtr fgBefore = Win32.GetForegroundWindow();
                IntPtr focused = ResolveKeyboardRecipient(hwnd);
                IntPtr recipient = (focused != hwnd && focused != IntPtr.Zero)
                    ? focused
                    : (preferredRecipient != IntPtr.Zero && Win32.IsWindow(preferredRecipient) ? preferredRecipient : hwnd);
                if (clear)
                {
                    Press(recipient, "ctrl+a", null, false);
                    Thread.Sleep(20);
                    Press(recipient, "backspace", null, false);
                    Thread.Sleep(20);
                }
                for (int i = 0; i < s.Length; i++)
                {
                    char ch = s[i];
                    if (ch == '\r')
                    {
                        if (i + 1 < s.Length && s[i + 1] == '\n') i++;
                        Win32.PostMessage(recipient, Win32.WM_CHAR, new UIntPtr((ushort)'\r'), new IntPtr(1));
                    }
                    else if (ch == '\n')
                    {
                        Win32.PostMessage(recipient, Win32.WM_CHAR, new UIntPtr((ushort)'\r'), new IntPtr(1));
                    }
                    else
                    {
                        Win32.PostMessage(recipient, Win32.WM_CHAR, new UIntPtr((ushort)ch), new IntPtr(1));
                    }
                    if ((i + 1) % 8 == 0) Thread.Sleep(2);
                }
                Win32.WaitQueueIdle(recipient, 220);

                if (!string.IsNullOrWhiteSpace(pressAfter))
                {
                    Thread.Sleep(30);
                    Press(recipient, pressAfter.Trim(), null, false);
                }
                IntPtr fgAfter = Win32.GetForegroundWindow();
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "method", "window_message" },
                    { "mode", "window_message" },
                    { "disruptionLevel", 4 },
                    { "typed", s.Length },
                    { "cleared", clear },
                    { "pressedAfter", string.IsNullOrWhiteSpace(pressAfter) ? null : pressAfter.Trim() },
                    { "foregroundChanged", fgBefore != fgAfter },
                    { "hint", "已通过后台 WM_CHAR 投递（未切前台、未动鼠标与剪贴板）。若目标窗口未接收文字，请优先用 set_value，或仅在确需前台时显式传 systemInput=true。" }
                };
            }

            _activity.WaitForInputGap(500, 2000, keyboardOnly: true, actionLabel: "输入文本");
            if (hwnd != IntPtr.Zero)
            {
                if (!Apps.ActivateForeground(hwnd, _activity, checkGap: false))
                    RequireForeground(hwnd, "输入文本");
            }

            if (clear)
            {
                Press(hwnd, "ctrl+a", null, true);
                Thread.Sleep(20);
                Press(hwnd, "backspace", null, true);
                Thread.Sleep(20);
            }

            bool useUnicode = mode == "unicode" || (mode == "auto" && s.IndexOf('\n') < 0 && s.IndexOf('\r') < 0 && s.Length <= 200);
            bool? clipboardRestored = null;

            if (useUnicode)
            {
                SendUnicodeText(s);
            }
            else
            {
                clipboardRestored = PasteWithClipboardRestore(s, hwnd);
            }

            if (!string.IsNullOrWhiteSpace(pressAfter))
            {
                Thread.Sleep(30);
                Press(hwnd, pressAfter.Trim(), null, true);
            }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "method", useUnicode ? "unicode" : "paste" },
                { "disruptionLevel", 1 },
                { "typed", s.Length },
                { "cleared", clear },
                { "pressedAfter", string.IsNullOrWhiteSpace(pressAfter) ? null : pressAfter.Trim() },
                { "clipboardRestored", clipboardRestored },
                { "fgTitle", Win32.SafeWindowTitle(Win32.GetForegroundWindow()) }
            };
        }

        private static void SendUnicodeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            var batch = new List<Win32.INPUT>(128);
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r')
                {
                    if (i + 1 < text.Length && text[i + 1] == '\n') i++;
                    batch.Add(MakeKey(0x0D, false));
                    batch.Add(MakeKey(0x0D, true));
                }
                else if (ch == '\n')
                {
                    batch.Add(MakeKey(0x0D, false));
                    batch.Add(MakeKey(0x0D, true));
                }
                else if (ch == '\t')
                {
                    batch.Add(MakeKey(0x09, false));
                    batch.Add(MakeKey(0x09, true));
                }
                else
                {
                    // UTF-16 code units (handles BMP + surrogate pairs / Emoji cleanly)
                    batch.Add(new Win32.INPUT
                    {
                        type = Win32.INPUT_KEYBOARD,
                        u = new Win32.INPUTUNION
                        {
                            ki = new Win32.KEYBDINPUT
                            {
                                wVk = 0, wScan = ch, dwFlags = Win32.KEYEVENTF_UNICODE,
                                dwExtraInfo = new UIntPtr(ActivityMonitor.AgentInputTag)
                            }
                        }
                    });
                    batch.Add(new Win32.INPUT
                    {
                        type = Win32.INPUT_KEYBOARD,
                        u = new Win32.INPUTUNION
                        {
                            ki = new Win32.KEYBDINPUT
                            {
                                wVk = 0, wScan = ch, dwFlags = Win32.KEYEVENTF_UNICODE | Win32.KEYEVENTF_KEYUP,
                                dwExtraInfo = new UIntPtr(ActivityMonitor.AgentInputTag)
                            }
                        }
                    });
                }
                if (batch.Count >= 120)
                {
                    SendAll(batch.ToArray());
                    batch.Clear();
                    Thread.Sleep(5);
                }
            }
            if (batch.Count > 0) SendAll(batch.ToArray());
            Thread.Sleep(20);
        }

        private bool PasteWithClipboardRestore(string text, IntPtr hwnd)
        {
            string prev = null;
            bool hadText = false;
            RunOnSta(() =>
            {
                try
                {
                    if (Clipboard.ContainsText())
                    {
                        prev = Clipboard.GetText();
                        hadText = true;
                    }
                    Clipboard.SetText(text);
                }
                catch (Exception ex)
                {
                    throw new HelperFailure("CLIPBOARD_BUSY", "写入剪贴板失败: " + ex.Message);
                }
            });
            Thread.Sleep(25);
            Press(hwnd, "ctrl+v", null, true);
            Thread.Sleep(60);
            Win32.WaitQueueIdle(hwnd != IntPtr.Zero ? hwnd : Win32.GetForegroundWindow(), 300);

            bool restored = false;
            if (hadText && prev != null)
            {
                RunOnSta(() =>
                {
                    try { Clipboard.SetText(prev); restored = true; }
                    catch { restored = false; }
                });
            }
            return restored;
        }

        private static void RunOnSta(Action action)
        {
            if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA)
            {
                action();
                return;
            }
            Exception captured = null;
            var t = new Thread(() =>
            {
                try { action(); }
                catch (Exception ex) { captured = ex; }
            });
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            t.Join(4000);
            if (captured != null) throw captured;
        }
    }
}
