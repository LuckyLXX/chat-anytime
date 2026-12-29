using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace PiDesktop.Helper
{
    internal static class Win32
    {
        public const uint GA_ROOT = 2;
        public const uint GW_HWNDPREV = 3;
        public const uint GW_OWNER = 4;
        public const uint PW_CLIENTONLY = 0x00000001;
        public const uint PW_RENDERFULLCONTENT = 0x00000002;
        public const uint SMTO_ABORTIFHUNG = 0x0002;

        public const int SW_HIDE = 0;
        public const int SW_SHOWNORMAL = 1;
        public const int SW_SHOWMINIMIZED = 2;
        public const int SW_MAXIMIZE = 3;
        public const int SW_SHOWNOACTIVATE = 4;
        public const int SW_MINIMIZE = 6;
        public const int SW_SHOWMINNOACTIVE = 7;
        public const int SW_RESTORE = 9;

        public const int SM_XVIRTUALSCREEN = 76;
        public const int SM_YVIRTUALSCREEN = 77;
        public const int SM_CXVIRTUALSCREEN = 78;
        public const int SM_CYVIRTUALSCREEN = 79;
        public const int SM_CXDOUBLECLK = 36;
        public const int SM_CYDOUBLECLK = 37;

        public const uint INPUT_MOUSE = 0;
        public const uint INPUT_KEYBOARD = 1;

        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;

        public const uint MOUSEEVENTF_MOVE = 0x0001;
        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;
        public const uint MOUSEEVENTF_HWHEEL = 0x01000;
        public const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
        public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

        public const uint WM_NULL = 0x0000;
        public const uint WM_CLOSE = 0x0010;
        public const uint WM_INPUT = 0x00FF;
        public const uint WM_KEYDOWN = 0x0100;
        public const uint WM_KEYUP = 0x0101;
        public const uint WM_CHAR = 0x0102;
        public const uint WM_MOUSEMOVE = 0x0200;
        public const uint WM_LBUTTONDOWN = 0x0201;
        public const uint WM_LBUTTONUP = 0x0202;
        public const uint WM_LBUTTONDBLCLK = 0x0203;
        public const uint WM_RBUTTONDOWN = 0x0204;
        public const uint WM_RBUTTONUP = 0x0205;
        public const uint WM_RBUTTONDBLCLK = 0x0206;
        public const uint WM_MBUTTONDOWN = 0x0207;
        public const uint WM_MBUTTONUP = 0x0208;
        public const uint WM_MBUTTONDBLCLK = 0x0209;
        public const uint WM_MOUSEWHEEL = 0x020A;
        public const uint WM_MOUSEHWHEEL = 0x020E;

        public const uint MK_LBUTTON = 0x0001;
        public const uint MK_RBUTTON = 0x0002;
        public const uint MK_SHIFT = 0x0004;
        public const uint MK_CONTROL = 0x0008;
        public const uint MK_MBUTTON = 0x0010;

        public const uint CWP_SKIPINVISIBLE = 0x0001;
        public const uint CWP_SKIPDISABLED = 0x0002;
        public const uint CWP_SKIPTRANSPARENT = 0x0004;

        public const int GCL_STYLE = -26;
        public const int GWL_STYLE = -16;
        public const int GWL_EXSTYLE = -20;
        public const long WS_POPUP = 0x80000000L;
        public const long WS_EX_TRANSPARENT = 0x00000020L;
        public const long WS_EX_TOOLWINDOW = 0x00000080L;
        public const long WS_EX_NOACTIVATE = 0x08000000L;
        public const uint CS_DBLCLKS = 0x0008;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        public const int DWMWA_CLOAKED = 14;

        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOZORDER = 0x0004;
        public const uint SWP_NOACTIVATE = 0x0010;

        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        public const uint DESKTOP_SWITCHDESKTOP = 0x0100;

        public const uint SPI_GETWHEELSCROLLLINES = 0x0068;
        public const uint SPI_GETWHEELSCROLLCHARS = 0x006C;
        public const uint SPI_GETMOUSEWHEELROUTING = 0x201C;

        public const uint MONITOR_DEFAULTTONEAREST = 2;
        public const int MDT_EFFECTIVE_DPI = 0;

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
            public int Width { get { return Right - Left; } }
            public int Height { get { return Bottom - Top; } }
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct GUITHREADINFO
        {
            public uint cbSize;
            public uint flags;
            public IntPtr hwndActive;
            public IntPtr hwndFocus;
            public IntPtr hwndCapture;
            public IntPtr hwndMenuOwner;
            public IntPtr hwndMoveSize;
            public IntPtr hwndCaret;
            public RECT rcCaret;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public uint type;
            public INPUTUNION u;
        }

        public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);
        [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder sb, int maxCount);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int maxCount);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int nCmdShow);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref POINT pt);
        [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hwnd, ref POINT pt);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
        [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT pt, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint uCmd);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
        [DllImport("user32.dll")] public static extern bool GetKeyboardState(byte[] lpKeyState);
        [DllImport("user32.dll")] public static extern bool SetKeyboardState(byte[] lpKeyState);
        [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);
        [DllImport("user32.dll")] public static extern uint MapVirtualKeyEx(uint uCode, uint uMapType, IntPtr dwhkl);
        [DllImport("user32.dll")] public static extern short VkKeyScanEx(char ch, IntPtr dwhkl);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool PostMessage(IntPtr hwnd, uint msg, UIntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern uint GetDoubleClickTime();
        [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, out uint pvParam, uint fWinIni);
        [DllImport("user32.dll")] public static extern IntPtr GetClassLongPtr(IntPtr hwnd, int nIndex);
        [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int nIndex);
        [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
        [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll")] public static extern long GetTickCount64();
        [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder exeName, ref uint size);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetApplicationUserModelId(IntPtr hProcess, ref uint length, StringBuilder aumid);

        public static string EnableDpiAwareness()
        {
            try
            {
                if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return "per_monitor_v2";
            }
            catch { }
            try
            {
                if (SetProcessDpiAwareness(2) == 0) return "per_monitor_v1";
            }
            catch { }
            try
            {
                if (SetProcessDPIAware()) return "system";
            }
            catch { }
            return "none";
        }

        public static bool IsDesktopLocked()
        {
            IntPtr h = OpenInputDesktop(0, false, DESKTOP_SWITCHDESKTOP);
            if (h == IntPtr.Zero) return true;
            CloseDesktop(h);
            return false;
        }

        public static string SafeWindowTitle(IntPtr hwnd)
        {
            try
            {
                int len = GetWindowTextLength(hwnd);
                if (len <= 0) return "";
                var sb = new StringBuilder(len + 2);
                GetWindowText(hwnd, sb, sb.Capacity);
                return sb.ToString();
            }
            catch { return ""; }
        }

        public static string SafeClassName(IntPtr hwnd)
        {
            try
            {
                var sb = new StringBuilder(256);
                GetClassName(hwnd, sb, sb.Capacity);
                return sb.ToString();
            }
            catch { return ""; }
        }

        public static bool IsCloaked(IntPtr hwnd)
        {
            try
            {
                int cloaked = 0;
                if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0)
                    return cloaked != 0;
            }
            catch { }
            return false;
        }

        public static uint WindowPid(IntPtr hwnd)
        {
            uint pid = 0;
            try { GetWindowThreadProcessId(hwnd, out pid); } catch { }
            return pid;
        }

        public static bool SameApp(IntPtr a, IntPtr b)
        {
            if (a == IntPtr.Zero || b == IntPtr.Zero) return false;
            if (a == b) return true;
            uint pa = WindowPid(a), pb = WindowPid(b);
            return pa != 0 && pa == pb;
        }

        public static IntPtr RootWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return IntPtr.Zero;
            IntPtr root = GetAncestor(hwnd, GA_ROOT);
            return root != IntPtr.Zero ? root : hwnd;
        }

        public static IntPtr WindowAt(int x, int y)
        {
            var pt = new POINT { X = x, Y = y };
            IntPtr h = WindowFromPoint(pt);
            return h == IntPtr.Zero ? IntPtr.Zero : RootWindow(h);
        }

        public static uint GetWindowDpiSafe(IntPtr hwnd)
        {
            try
            {
                uint d = GetDpiForWindow(hwnd);
                if (d > 0) return d;
            }
            catch { }
            return 96;
        }

        public static uint GetMonitorDpiSafe(IntPtr hwnd)
        {
            try
            {
                IntPtr mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                if (mon != IntPtr.Zero)
                {
                    uint dx, dy;
                    if (GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, out dx, out dy) == 0 && dx > 0) return dx;
                }
            }
            catch { }
            return GetWindowDpiSafe(hwnd);
        }

        public static string ProcessExePath(uint pid)
        {
            if (pid == 0) return "";
            IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h == IntPtr.Zero) return "";
            try
            {
                uint size = 1024;
                var sb = new StringBuilder((int)size);
                if (QueryFullProcessImageName(h, 0, sb, ref size)) return sb.ToString();
            }
            catch { }
            finally { CloseHandle(h); }
            return "";
        }

        public static string ProcessAumid(uint pid)
        {
            if (pid == 0) return "";
            IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h == IntPtr.Zero) return "";
            try
            {
                uint len = 256;
                var sb = new StringBuilder((int)len);
                int rc = GetApplicationUserModelId(h, ref len, sb);
                if (rc == 0) return sb.ToString();
            }
            catch { }
            finally { CloseHandle(h); }
            return "";
        }

        public static string ExeDisplayName(string exePath)
        {
            if (string.IsNullOrEmpty(exePath)) return "";
            try
            {
                var info = FileVersionInfo.GetVersionInfo(exePath);
                if (!string.IsNullOrWhiteSpace(info.FileDescription)) return info.FileDescription.Trim();
                if (!string.IsNullOrWhiteSpace(info.ProductName)) return info.ProductName.Trim();
            }
            catch { }
            try { return System.IO.Path.GetFileNameWithoutExtension(exePath); }
            catch { return exePath; }
        }

        public static WindowGeometry ReadGeometry(IntPtr hwnd)
        {
            RECT winRect;
            if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out winRect, Marshal.SizeOf(typeof(RECT))) != 0)
            {
                GetWindowRect(hwnd, out winRect);
            }
            RECT client;
            GetClientRect(hwnd, out client);
            var origin = new POINT { X = 0, Y = 0 };
            ClientToScreen(hwnd, ref origin);
            uint dpi = GetWindowDpiSafe(hwnd);
            return new WindowGeometry
            {
                Hwnd = hwnd,
                WindowLeft = winRect.Left,
                WindowTop = winRect.Top,
                WindowWidth = Math.Max(0, winRect.Width),
                WindowHeight = Math.Max(0, winRect.Height),
                ClientLeft = origin.X,
                ClientTop = origin.Y,
                ClientWidth = Math.Max(0, client.Width),
                ClientHeight = Math.Max(0, client.Height),
                Dpi = dpi
            };
        }

        public static bool WaitQueueIdle(IntPtr hwnd, int timeoutMs = 300)
        {
            if (hwnd == IntPtr.Zero) return false;
            UIntPtr res;
            return SendMessageTimeout(hwnd, WM_NULL, UIntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, (uint)timeoutMs, out res) != IntPtr.Zero;
        }

        /// <summary>
        /// Enumerates visible same-process popup / owned floating windows positioned ABOVE mainHwnd in Z-order
        /// that overlap mainHwnd's client area (e.g. WeChat emoji panel, context menus, ComboBox dropdowns, WPS popovers).
        /// Returned in bottom-to-top Z-order so callers can composite them cleanly.
        /// </summary>
        public static List<PopupWindowEntry> FindOwnedPopups(IntPtr mainHwnd, WindowGeometry mainGeom)
        {
            var result = new List<PopupWindowEntry>();
            if (mainHwnd == IntPtr.Zero || mainGeom == null || mainGeom.ClientWidth <= 0 || mainGeom.ClientHeight <= 0)
                return result;
            uint mainPid = WindowPid(mainHwnd);
            if (mainPid == 0) return result;
            int cl = mainGeom.ClientLeft;
            int ct = mainGeom.ClientTop;
            int cr = cl + mainGeom.ClientWidth;
            int cb = ct + mainGeom.ClientHeight;

            var topDown = new List<PopupWindowEntry>();
            EnumWindows((h, _) =>
            {
                if (h == mainHwnd) return false; // Reached mainHwnd in top-to-bottom Z-order; stop here
                if (!IsWindowVisible(h) || IsIconic(h) || IsCloaked(h)) return true;
                if (WindowPid(h) != mainPid) return true;

                long exStyle = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
                if ((exStyle & WS_EX_TRANSPARENT) != 0) return true;

                string cls = SafeClassName(h);
                if (cls == "SysShadow" || cls == "Windows.UI.Core.CoreWindow" || cls == "IME" || cls == "MSCTFIME UI")
                    return true;

                RECT r;
                if (!GetWindowRect(h, out r)) return true;
                if (r.Width < 16 || r.Height < 16) return true;

                // Must intersect the main window's client area (ignore unrelated off-monitor widgets)
                if (r.Right <= cl || r.Left >= cr || r.Bottom <= ct || r.Top >= cb) return true;

                IntPtr owner = GetWindow(h, GW_OWNER);
                bool ownedByMain = owner == mainHwnd || (owner != IntPtr.Zero && GetAncestor(owner, GA_ROOT) == mainHwnd);
                long style = GetWindowLongPtr(h, GWL_STYLE).ToInt64();
                bool popupStyle = (style & WS_POPUP) != 0 || (exStyle & WS_EX_TOOLWINDOW) != 0 || (exStyle & WS_EX_NOACTIVATE) != 0;
                bool menuOrPopupCls = cls == "#32768" || cls == "ComboLBox"
                    || cls.IndexOf("Popup", StringComparison.OrdinalIgnoreCase) >= 0
                    || cls.IndexOf("Menu", StringComparison.OrdinalIgnoreCase) >= 0
                    || cls.IndexOf("DropShadow", StringComparison.OrdinalIgnoreCase) >= 0;
                string title = SafeWindowTitle(h);
                bool untitledPopup = string.IsNullOrWhiteSpace(title) && popupStyle;

                if (!ownedByMain && !(popupStyle && (menuOrPopupCls || untitledPopup)))
                    return true;

                topDown.Add(new PopupWindowEntry
                {
                    Hwnd = h,
                    Title = title,
                    ClassName = cls,
                    Rect = r
                });
                return topDown.Count < 8;
            }, IntPtr.Zero);

            // Reverse to bottom-to-top Z-order for compositing
            for (int i = topDown.Count - 1; i >= 0; i--)
                result.Add(topDown[i]);
            return result;
        }

        /// <summary>
        /// Returns true if hwnd is an owned floating popup / dropdown / menu / toolwindow
        /// (such as WeChat's Qt search dropdown or emoji panel, #32768 context menu, ComboLBox).
        /// </summary>
        public static bool IsOwnedOrPopupWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;
            IntPtr owner = GetWindow(hwnd, GW_OWNER);
            if (owner != IntPtr.Zero) return true;
            long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
            long exStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            if ((exStyle & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) != 0) return true;
            if ((style & WS_POPUP) != 0)
            {
                string cls = SafeClassName(hwnd);
                if (cls == "#32768" || cls == "ComboLBox"
                    || cls.IndexOf("Popup", StringComparison.OrdinalIgnoreCase) >= 0
                    || cls.IndexOf("Menu", StringComparison.OrdinalIgnoreCase) >= 0
                    || cls.IndexOf("DropShadow", StringComparison.OrdinalIgnoreCase) >= 0
                    || string.IsNullOrWhiteSpace(SafeWindowTitle(hwnd)))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Resolves the main owner window of a transient popup (via GW_OWNER or largest visible non-popup window of same PID).
        /// </summary>
        public static IntPtr ResolvePopupOwnerRoot(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return IntPtr.Zero;
            IntPtr owner = GetWindow(hwnd, GW_OWNER);
            if (owner != IntPtr.Zero && IsWindow(owner)) return RootWindow(owner);
            uint pid = WindowPid(hwnd);
            if (pid == 0) return IntPtr.Zero;
            IntPtr best = IntPtr.Zero;
            long bestArea = 0;
            EnumWindows((h, _) =>
            {
                if (h == hwnd || !IsWindowVisible(h) || IsIconic(h) || IsCloaked(h)) return true;
                if (WindowPid(h) != pid) return true;
                if (IsOwnedOrPopupWindow(h)) return true;
                RECT r;
                if (GetWindowRect(h, out r))
                {
                    long area = (long)Math.Max(0, r.Width) * Math.Max(0, r.Height);
                    if (area > bestArea) { bestArea = area; best = h; }
                }
                return true;
            }, IntPtr.Zero);
            return best;
        }
    }

    internal sealed class PopupWindowEntry
    {
        public IntPtr Hwnd;
        public string Title;
        public string ClassName;
        public Win32.RECT Rect;
    }

    internal sealed class WindowGeometry
    {
        public IntPtr Hwnd;
        public int WindowLeft;
        public int WindowTop;
        public int WindowWidth;
        public int WindowHeight;
        public int ClientLeft;
        public int ClientTop;
        public int ClientWidth;
        public int ClientHeight;
        public uint Dpi;

        public bool SameClientShape(WindowGeometry other)
        {
            if (other == null) return false;
            return ClientWidth == other.ClientWidth && ClientHeight == other.ClientHeight && Dpi == other.Dpi;
        }

        public Dictionary<string, object> ToBoundsDict()
        {
            return new Dictionary<string, object>
            {
                { "x", WindowLeft }, { "y", WindowTop }, { "width", WindowWidth }, { "height", WindowHeight }
            };
        }

        public Dictionary<string, object> ToClientBoundsDict()
        {
            return new Dictionary<string, object>
            {
                { "x", ClientLeft }, { "y", ClientTop }, { "width", ClientWidth }, { "height", ClientHeight }
            };
        }
    }
}
