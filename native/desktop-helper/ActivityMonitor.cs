using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace PiDesktop.Helper
{
    /// <summary>
    /// Raw Input (WM_INPUT) monitor on a dedicated WinForms message thread.
    /// 1) Tracks human-only keyboard &amp; mouse idle time (excluding AgentInputTag) for Input Gap yielding.
    /// 2) Tracks external user interaction with watched windows so the agent knows to re-observe.
    /// </summary>
    internal sealed class ActivityMonitor : IDisposable
    {
        public const uint AgentInputTag = 0x50494454; // "PIDT"
        private const uint RIDEV_INPUTSINK = 0x00000100;
        private const uint RIDEV_REMOVE = 0x00000001;
        private const uint RID_INPUT = 0x10000003;
        private const uint RIM_TYPEMOUSE = 0;
        private const uint RIM_TYPEKEYBOARD = 1;

        [Flags]
        private enum RawMouseButtons : ushort
        {
            LeftDown = 0x0001, RightDown = 0x0004, MiddleDown = 0x0010,
            Button4Down = 0x0040, Button5Down = 0x0100,
            Wheel = 0x0400, HorizontalWheel = 0x0800
        }

        private const RawMouseButtons MousePressMask =
            RawMouseButtons.LeftDown | RawMouseButtons.RightDown | RawMouseButtons.MiddleDown |
            RawMouseButtons.Button4Down | RawMouseButtons.Button5Down;
        private const RawMouseButtons MouseWheelMask =
            RawMouseButtons.Wheel | RawMouseButtons.HorizontalWheel;

        [StructLayout(LayoutKind.Sequential)]
        private struct RAWINPUTDEVICE
        {
            public ushort usUsagePage;
            public ushort usUsage;
            public uint dwFlags;
            public IntPtr hwndTarget;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RAWINPUTHEADER
        {
            public uint dwType;
            public uint dwSize;
            public IntPtr hDevice;
            public IntPtr wParam;
        }

        [StructLayout(LayoutKind.Explicit, Size = 24)]
        private struct RAWPAYLOAD
        {
            [FieldOffset(4)] public RawMouseButtons usButtonFlags;
            [FieldOffset(12)] public int lLastX;
            [FieldOffset(16)] public int lLastY;
            [FieldOffset(20)] public uint ulMouseExtraInformation;
            [FieldOffset(12)] public uint ulKeyboardExtraInformation;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RAWPACKET
        {
            public RAWINPUTHEADER header;
            public RAWPAYLOAD data;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct LASTINPUTINFO
        {
            public uint cbSize;
            public uint dwTime;
        }

        [DllImport("user32.dll")] private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);
        [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, out RAWPACKET pData, ref uint pcbSize, uint cbSizeHeader);
        [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
        [DllImport("user32.dll")] private static extern uint GetMessagePos();

        private readonly object _watchLock = new object();
        private readonly Dictionary<long, long> _watchedUntil = new Dictionary<long, long>();
        private readonly Dictionary<long, string> _watchedTitles = new Dictionary<long, string>();
        private readonly Dictionary<long, string> _touchedEvents = new Dictionary<long, string>();

        private long _lastHumanInputTick;
        private long _lastHumanKeyboardTick;
        private volatile bool _available;
        private volatile bool _disposed;
        private Thread _thread;
        private ApplicationContext _appCtx;
        private SinkWindow _sink;
        private readonly ManualResetEventSlim _ready = new ManualResetEventSlim(false);

        public bool Available { get { return _available; } }

        public ActivityMonitor()
        {
            long now = Win32.GetTickCount64();
            _lastHumanInputTick = now - 60000;
            _lastHumanKeyboardTick = now - 60000;
            try
            {
                var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
                if (GetLastInputInfo(ref info))
                {
                    long expanded = ExpandTick(info.dwTime);
                    _lastHumanInputTick = expanded;
                    _lastHumanKeyboardTick = expanded;
                }
            }
            catch { }

            _thread = new Thread(RunLoop);
            _thread.IsBackground = true;
            _thread.SetApartmentState(ApartmentState.STA);
            _thread.Name = "DesktopActivityMonitor";
            _thread.Start();
            _ready.Wait(1500);
        }

        private static long ExpandTick(uint tick32)
        {
            long now = Win32.GetTickCount64();
            return now - unchecked((uint)now - tick32);
        }

        private void RunLoop()
        {
            try
            {
                _sink = new SinkWindow(this);
                _available = _sink.Registered;
                _appCtx = new ApplicationContext();
                _ready.Set();
                Application.Run(_appCtx);
            }
            catch
            {
                _available = false;
                _ready.Set();
            }
            finally
            {
                try { if (_sink != null) _sink.Dispose(); } catch { }
            }
        }

        private sealed class SinkWindow : NativeWindow, IDisposable
        {
            private readonly ActivityMonitor _owner;
            private readonly uint _headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
            public bool Registered { get; private set; }

            public SinkWindow(ActivityMonitor owner)
            {
                _owner = owner;
                CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
                var devices = new[]
                {
                    new RAWINPUTDEVICE { usUsagePage = 1, usUsage = 2, dwFlags = RIDEV_INPUTSINK, hwndTarget = Handle }, // Mouse
                    new RAWINPUTDEVICE { usUsagePage = 1, usUsage = 6, dwFlags = RIDEV_INPUTSINK, hwndTarget = Handle }, // Keyboard
                };
                Registered = RegisterRawInputDevices(devices, (uint)devices.Length, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
            }

            protected override void WndProc(ref Message m)
            {
                if (m.Msg == (int)Win32.WM_INPUT)
                {
                    uint size = (uint)Marshal.SizeOf(typeof(RAWPACKET));
                    RAWPACKET pkt;
                    if (GetRawInputData(m.LParam, RID_INPUT, out pkt, ref size, _headerSize) != uint.MaxValue)
                    {
                        bool isHuman = false;
                        bool isKeyboard = false;
                        if (pkt.header.dwType == RIM_TYPEMOUSE)
                        {
                            // Real hardware devices have non-zero hDevice; synthetic SendInput has hDevice == 0 and our AgentInputTag.
                            bool hasButtonsOrWheel = pkt.data.usButtonFlags != 0;
                            int motion = Math.Abs(pkt.data.lLastX) + Math.Abs(pkt.data.lLastY);
                            // Filter zero-delta / 1px optical-sensor micro-jitter packets with no button activity
                            if (hasButtonsOrWheel || motion >= 2)
                            {
                                isHuman = pkt.header.hDevice != IntPtr.Zero || pkt.data.ulMouseExtraInformation != AgentInputTag;
                            }
                        }
                        else if (pkt.header.dwType == RIM_TYPEKEYBOARD)
                        {
                            isKeyboard = true;
                            isHuman = pkt.header.hDevice != IntPtr.Zero || pkt.data.ulKeyboardExtraInformation != AgentInputTag;
                        }
                        if (isHuman)
                        {
                            long now = Win32.GetTickCount64();
                            Interlocked.Exchange(ref _owner._lastHumanInputTick, now);
                            if (isKeyboard)
                            {
                                Interlocked.Exchange(ref _owner._lastHumanKeyboardTick, now);
                                _owner.RecordWindowHitKeyboard(now);
                            }
                            else
                            {
                                _owner.RecordWindowHitMouse(pkt.data.usButtonFlags, now);
                            }
                        }
                    }
                }
                base.WndProc(ref m);
            }

            public void Dispose()
            {
                try
                {
                    if (Registered)
                    {
                        var remove = new[]
                        {
                            new RAWINPUTDEVICE { usUsagePage = 1, usUsage = 2, dwFlags = RIDEV_REMOVE, hwndTarget = IntPtr.Zero },
                            new RAWINPUTDEVICE { usUsagePage = 1, usUsage = 6, dwFlags = RIDEV_REMOVE, hwndTarget = IntPtr.Zero },
                        };
                        RegisterRawInputDevices(remove, (uint)remove.Length, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
                    }
                }
                catch { }
                try { if (Handle != IntPtr.Zero) DestroyHandle(); } catch { }
            }
        }

        public void WatchWindow(IntPtr hwnd, string title, int durationMs = 30000)
        {
            if (hwnd == IntPtr.Zero || durationMs <= 0) return;
            long id = hwnd.ToInt64();
            long until = Win32.GetTickCount64() + durationMs;
            lock (_watchLock)
            {
                _watchedUntil[id] = until;
                if (!string.IsNullOrEmpty(title)) _watchedTitles[id] = title;
            }
        }

        private void RecordWindowHitKeyboard(long now)
        {
            lock (_watchLock) { if (_watchedUntil.Count == 0) return; }
            var info = new Win32.GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(Win32.GUITHREADINFO)) };
            if (!Win32.GetGUIThreadInfo(0, ref info)) return;
            IntPtr target = info.hwndFocus != IntPtr.Zero ? info.hwndFocus : info.hwndActive;
            if (target == IntPtr.Zero) return;
            MarkIfWatched(Win32.RootWindow(target), "keyboard", now);
        }

        private void RecordWindowHitMouse(RawMouseButtons buttons, long now)
        {
            if ((buttons & (MousePressMask | MouseWheelMask)) == 0) return;
            lock (_watchLock) { if (_watchedUntil.Count == 0) return; }
            var info = new Win32.GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(Win32.GUITHREADINFO)) };
            Win32.GetGUIThreadInfo(0, ref info);
            IntPtr target = info.hwndCapture;
            if (target == IntPtr.Zero)
            {
                uint pos = GetMessagePos();
                int x = (short)(pos & 0xFFFF);
                int y = (short)((pos >> 16) & 0xFFFF);
                target = Win32.WindowAt(x, y);
            }
            if ((buttons & MouseWheelMask) != 0)
            {
                uint routing;
                if (Win32.SystemParametersInfo(Win32.SPI_GETMOUSEWHEELROUTING, 0, out routing, 0) && routing == 0 && info.hwndFocus != IntPtr.Zero)
                    target = info.hwndFocus;
            }
            if (target == IntPtr.Zero) return;
            MarkIfWatched(Win32.RootWindow(target), (buttons & MouseWheelMask) != 0 ? "scroll" : "mouse", now);
        }

        private void MarkIfWatched(IntPtr rootHwnd, string kind, long now)
        {
            if (rootHwnd == IntPtr.Zero) return;
            long id = rootHwnd.ToInt64();
            lock (_watchLock)
            {
                long until;
                if (!_watchedUntil.TryGetValue(id, out until)) return;
                if (now > until)
                {
                    _watchedUntil.Remove(id);
                    return;
                }
                _watchedUntil.Remove(id); // Consume watch on first external touch
                _touchedEvents[id] = kind;
            }
        }

        public List<Dictionary<string, object>> TakeWindowActivity()
        {
            var result = new List<Dictionary<string, object>>();
            long now = Win32.GetTickCount64();
            lock (_watchLock)
            {
                var expired = new List<long>();
                foreach (var kv in _watchedUntil)
                {
                    if (now > kv.Value) expired.Add(kv.Key);
                }
                foreach (var k in expired) _watchedUntil.Remove(k);

                foreach (var kv in _touchedEvents)
                {
                    string title;
                    if (!_watchedTitles.TryGetValue(kv.Key, out title))
                        title = Win32.SafeWindowTitle(new IntPtr(kv.Key));
                    result.Add(new Dictionary<string, object>
                    {
                        { "hwnd", kv.Key },
                        { "title", title ?? "" },
                        { "kind", kv.Value },
                        { "source", "external-input" }
                    });
                }
                _touchedEvents.Clear();
            }
            return result;
        }

        public long HumanIdleMs(bool keyboardOnly)
        {
            long now = Win32.GetTickCount64();
            long last = keyboardOnly
                ? Interlocked.Read(ref _lastHumanKeyboardTick)
                : Interlocked.Read(ref _lastHumanInputTick);
            return Math.Max(0, now - last);
        }

        /// <summary>
        /// Input Gap guard: wait politely for human keyboard/mouse quiet period before disruptive actions.
        /// Throws HelperFailure("USER_ACTIVE") if human keeps interacting until maxWaitMs expires.
        /// </summary>
        public void WaitForInputGap(int quietForMs, int maxWaitMs, bool keyboardOnly, string actionLabel)
        {
            if (!_available || quietForMs <= 0) return;
            long deadline = Win32.GetTickCount64() + Math.Max(quietForMs, maxWaitMs);
            while (true)
            {
                long idle = HumanIdleMs(keyboardOnly);
                if (idle >= quietForMs) return;
                long now = Win32.GetTickCount64();
                if (now >= deadline)
                {
                    throw new HelperFailure(
                        "USER_ACTIVE",
                        string.Format("检测到用户正在操作{0}（距上次输入仅 {1}ms），已礼让并取消本次「{2}」——请继续后台任务或等待用户停手后再试。",
                            keyboardOnly ? "键盘" : "鼠标/键盘", idle, actionLabel),
                        new Dictionary<string, object>
                        {
                            { "idle_ms", idle },
                            { "quiet_required_ms", quietForMs },
                            { "action", actionLabel }
                        });
                }
                int sleep = (int)Math.Min(50, Math.Max(15, quietForMs - idle));
                long remaining = deadline - now;
                if (sleep > remaining) sleep = (int)Math.Max(1, remaining);
                Thread.Sleep(sleep);
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { if (_appCtx != null) _appCtx.ExitThread(); } catch { }
            try { if (_thread != null && _thread.IsAlive) _thread.Join(300); } catch { }
        }
    }
}
