using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace PiDesktop.Helper
{
    internal sealed class PopupOverlayInfo
    {
        public IntPtr Hwnd;
        public string Title;
        public string ClassName;
        public int[] ClientRect; // [x1, y1, x2, y2] in main window client coordinates
        public int[] NormBounds; // [nx1, ny1, nx2, ny2] in 0..999 main window client normalized coordinates

        public Dictionary<string, object> ToDict()
        {
            return new Dictionary<string, object>
            {
                { "hwnd", Hwnd.ToInt64() },
                { "title", Title ?? "" },
                { "class", ClassName ?? "" },
                { "rect", ClientRect },
                { "normBounds", NormBounds }
            };
        }
    }

    internal sealed class CaptureResult
    {
        public Bitmap FullClientBitmap;
        public string Mode; // "wgc" | "printwindow" | "foreground"
        public bool Restored;
        public bool FgOk = true;
        public string FgTitle = "";
        public List<PopupOverlayInfo> CompositedPopups = new List<PopupOverlayInfo>();
    }

    internal static class CaptureAndOcr
    {
        private const uint RO_INIT_MULTITHREADED = 1;
        private const int RPC_E_CHANGED_MODE = unchecked((int)0x80010106);
        private const uint D3D_DRIVER_TYPE_HARDWARE = 1;
        private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
        private const uint D3D11_SDK_VERSION = 7;

        [ComImport]
        [Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IGraphicsCaptureItemInterop
        {
            [PreserveSig]
            int CreateForWindow(IntPtr window, ref Guid iid, out IntPtr result);
            [PreserveSig]
            int CreateForMonitor(IntPtr monitor, ref Guid iid, out IntPtr result);
        }

        [ComImport]
        [Guid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private unsafe interface IMemoryBufferByteAccess
        {
            void GetBuffer(out byte* buffer, out uint capacity);
        }

        [DllImport("combase.dll", ExactSpelling = true)]
        private static extern int RoInitialize(uint initType);

        [DllImport("combase.dll", ExactSpelling = true)]
        private static extern void RoUninitialize();

        [DllImport("combase.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        private static extern int WindowsCreateString(string sourceString, uint length, out IntPtr hstring);

        [DllImport("combase.dll", ExactSpelling = true)]
        private static extern int WindowsDeleteString(IntPtr hstring);

        [DllImport("combase.dll", ExactSpelling = true)]
        private static extern int RoGetActivationFactory(IntPtr activatableClassId, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IGraphicsCaptureItemInterop factory);

        [DllImport("d3d11.dll", ExactSpelling = true)]
        private static extern int D3D11CreateDevice(
            IntPtr pAdapter, uint driverType, IntPtr software, uint flags,
            IntPtr pFeatureLevels, uint featureLevels, uint sdkVersion,
            out IntPtr ppDevice, out uint pFeatureLevel, out IntPtr ppImmediateContext);

        [DllImport("d3d11.dll", ExactSpelling = true)]
        private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);

        private static OcrEngine _ocrEngine;
        private static bool _ocrInitAttempted;
        private static string _ocrLanguage = "";

        public static bool IsWgcSupported()
        {
            try { return GraphicsCaptureSession.IsSupported(); }
            catch { return false; }
        }

        public static string[] AvailableOcrLanguages()
        {
            try
            {
                return OcrEngine.AvailableRecognizerLanguages.Select(l => l.LanguageTag).ToArray();
            }
            catch { return new string[0]; }
        }

        private static OcrEngine GetOcrEngine()
        {
            if (!_ocrInitAttempted)
            {
                _ocrInitAttempted = true;
                try
                {
                    var langs = OcrEngine.AvailableRecognizerLanguages;
                    // Prefer Simplified Chinese (which also recognizes English/numbers on Windows!)
                    var zh = langs.FirstOrDefault(l => l.LanguageTag.StartsWith("zh-Hans", StringComparison.OrdinalIgnoreCase))
                        ?? langs.FirstOrDefault(l => l.LanguageTag.StartsWith("zh", StringComparison.OrdinalIgnoreCase));
                    if (zh != null)
                    {
                        _ocrEngine = OcrEngine.TryCreateFromLanguage(zh);
                        if (_ocrEngine != null) _ocrLanguage = zh.LanguageTag;
                    }
                    if (_ocrEngine == null)
                    {
                        _ocrEngine = OcrEngine.TryCreateFromUserProfileLanguages();
                        if (_ocrEngine != null) _ocrLanguage = _ocrEngine.RecognizerLanguage.LanguageTag;
                    }
                    if (_ocrEngine == null && langs.Count > 0)
                    {
                        _ocrEngine = OcrEngine.TryCreateFromLanguage(langs[0]);
                        if (_ocrEngine != null) _ocrLanguage = langs[0].LanguageTag;
                    }
                }
                catch { _ocrEngine = null; }
            }
            return _ocrEngine;
        }

        private static T AwaitWinRt<T>(IAsyncOperation<T> op, int timeoutMs = 4000)
        {
            var done = new ManualResetEventSlim(false);
            op.Completed = (info, status) => done.Set();
            if (op.Status == AsyncStatus.Started)
            {
                if (!done.Wait(timeoutMs))
                {
                    try { op.Cancel(); } catch { }
                    throw new TimeoutException("WinRT async operation timed out");
                }
            }
            if (op.Status == AsyncStatus.Error) throw op.ErrorCode ?? new InvalidOperationException("WinRT operation failed");
            if (op.Status == AsyncStatus.Canceled) throw new OperationCanceledException("WinRT operation canceled");
            return op.GetResults();
        }

        /// <summary>
        /// Best-effort background window client-area capture:
        /// 1) Windows Graphics Capture (WGC) GPU frame (non-intrusive, handles DWM/Chromium/UWP)
        /// 2) PrintWindow(PW_CLIENTONLY | PW_RENDERFULLCONTENT)
        /// 3) Foreground CopyFromScreen fallback
        /// </summary>
        public static CaptureResult CaptureWindowBest(IntPtr hwnd, WindowGeometry geom, ActivityMonitor activity)
        {
            bool restored = false;
            if (Win32.IsIconic(hwnd))
            {
                Win32.ShowWindow(hwnd, Win32.SW_SHOWNOACTIVATE);
                Apps.WaitRestored(hwnd, 250);
                restored = true;
                geom = Win32.ReadGeometry(hwnd);
            }
            if (geom.ClientWidth <= 0 || geom.ClientHeight <= 0)
                throw new HelperFailure("WINDOW_MINIMIZED", "窗口客户区尺寸为 0（可能仍处于最小化或隐藏状态）");

            // 1) Try WGC first (cropped to client area relative to window frame)
            if (IsWgcSupported())
            {
                try
                {
                    Bitmap wgcBmp = TryCaptureWgcClient(hwnd, geom);
                    if (wgcBmp != null && !IsBlankBitmap(wgcBmp))
                    {
                        var popups = CompositeOwnedPopups(hwnd, geom, wgcBmp, true);
                        return new CaptureResult
                        {
                            FullClientBitmap = wgcBmp,
                            Mode = "wgc",
                            Restored = restored,
                            FgOk = true,
                            CompositedPopups = popups
                        };
                    }
                    if (wgcBmp != null) wgcBmp.Dispose();
                }
                catch { }
            }

            // 2) Fallback: PrintWindow flags=3 (PW_CLIENTONLY | PW_RENDERFULLCONTENT)
            try
            {
                Bitmap pwBmp = TryCapturePrintWindow(hwnd, geom.ClientWidth, geom.ClientHeight);
                if (pwBmp != null && !IsBlankBitmap(pwBmp))
                {
                    var popups = CompositeOwnedPopups(hwnd, geom, pwBmp, true);
                    return new CaptureResult
                    {
                        FullClientBitmap = pwBmp,
                        Mode = "printwindow",
                        Restored = restored,
                        FgOk = true,
                        CompositedPopups = popups
                    };
                }
                if (pwBmp != null) pwBmp.Dispose();
            }
            catch { }

            // 3) Last resort: only copy from screen if target window is ALREADY foreground (NEVER hijack focus during observe!)
            IntPtr fgCheck = Win32.GetForegroundWindow();
            if (fgCheck != hwnd && !Win32.SameApp(fgCheck, hwnd))
            {
                throw new HelperFailure("CAPTURE_BACKGROUND_FAILED", "后台 WGC 与 PrintWindow 均未抓到有效画面（为保护用户前台工作未强行切换焦点；如需抓前台画面请显式调用 computer_window(action=\"activate\")）。");
            }
            geom = Win32.ReadGeometry(hwnd);
            var screenBmp = new Bitmap(geom.ClientWidth, geom.ClientHeight, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(screenBmp))
            {
                g.CopyFromScreen(geom.ClientLeft, geom.ClientTop, 0, 0, new System.Drawing.Size(geom.ClientWidth, geom.ClientHeight), CopyPixelOperation.SourceCopy);
            }
            IntPtr fg = Win32.GetForegroundWindow();
            var fgPopups = CompositeOwnedPopups(hwnd, geom, screenBmp, false);
            return new CaptureResult
            {
                FullClientBitmap = screenBmp,
                Mode = "foreground",
                Restored = restored,
                FgOk = fg == hwnd || Win32.SameApp(fg, hwnd),
                FgTitle = Win32.SafeWindowTitle(fg),
                CompositedPopups = fgPopups
            };
        }

        /// <summary>
        /// Strictly non-intrusive background-only capture for live PiP preview streaming:
        /// prefers PrintWindow(PW_CLIENTONLY | PW_RENDERFULLCONTENT) first so polling never creates
        /// D3D11/WGC session churn or Windows DWM capture-border flicker, falling back to WGC only
        /// when PrintWindow yields a blank surface (e.g. DirectComposition/UWP). NEVER steals focus.
        /// </summary>
        public static CaptureResult CaptureWindowBackgroundOnly(IntPtr hwnd, WindowGeometry geom)
        {
            if (Win32.IsIconic(hwnd) || geom.ClientWidth <= 0 || geom.ClientHeight <= 0)
            {
                return null;
            }
            try
            {
                Bitmap pwBmp = TryCapturePrintWindow(hwnd, geom.ClientWidth, geom.ClientHeight);
                if (pwBmp != null && !IsBlankBitmap(pwBmp))
                {
                    var popups = CompositeOwnedPopups(hwnd, geom, pwBmp, true);
                    return new CaptureResult
                    {
                        FullClientBitmap = pwBmp,
                        Mode = "printwindow",
                        Restored = false,
                        FgOk = true,
                        CompositedPopups = popups
                    };
                }
                if (pwBmp != null) pwBmp.Dispose();
            }
            catch { }
            if (IsWgcSupported())
            {
                try
                {
                    Bitmap wgcBmp = TryCaptureWgcClient(hwnd, geom);
                    if (wgcBmp != null && !IsBlankBitmap(wgcBmp))
                    {
                        var popups = CompositeOwnedPopups(hwnd, geom, wgcBmp, true);
                        return new CaptureResult
                        {
                            FullClientBitmap = wgcBmp,
                            Mode = "wgc",
                            Restored = false,
                            FgOk = true,
                            CompositedPopups = popups
                        };
                    }
                    if (wgcBmp != null) wgcBmp.Dispose();
                }
                catch { }
            }
            return null;
        }

        /// <summary>
        /// Finds visible same-process owned popups / menus / emoji panels floating above mainHwnd and
        /// optionally composites their rendered surfaces onto canvas at exact relative client offsets.
        /// </summary>
        private static List<PopupOverlayInfo> CompositeOwnedPopups(IntPtr mainHwnd, WindowGeometry geom, Bitmap canvas, bool paintOntoCanvas)
        {
            var infos = new List<PopupOverlayInfo>();
            if (canvas == null || geom == null || geom.ClientWidth <= 0 || geom.ClientHeight <= 0) return infos;
            List<PopupWindowEntry> popups;
            try { popups = Win32.FindOwnedPopups(mainHwnd, geom); }
            catch { return infos; }
            if (popups == null || popups.Count == 0) return infos;

            Graphics g = null;
            try
            {
                if (paintOntoCanvas)
                {
                    g = Graphics.FromImage(canvas);
                    g.CompositingMode = CompositingMode.SourceOver;
                }
                foreach (var pop in popups)
                {
                    int w = pop.Rect.Width;
                    int h = pop.Rect.Height;
                    if (w <= 0 || h <= 0) continue;
                    int dx = pop.Rect.Left - geom.ClientLeft;
                    int dy = pop.Rect.Top - geom.ClientTop;
                    bool painted = !paintOntoCanvas;

                    if (paintOntoCanvas && g != null)
                    {
                        Bitmap popBmp = null;
                        try
                        {
                            popBmp = TryCapturePrintWindowFull(pop.Hwnd, w, h);
                            if (popBmp != null && IsBlankBitmap(popBmp))
                            {
                                popBmp.Dispose();
                                popBmp = null;
                            }
                            if (popBmp == null && IsWgcSupported())
                            {
                                popBmp = TryCaptureWgcFullWindow(pop.Hwnd);
                                if (popBmp != null && IsBlankBitmap(popBmp))
                                {
                                    popBmp.Dispose();
                                    popBmp = null;
                                }
                            }
                            if (popBmp != null)
                            {
                                g.DrawImage(popBmp, dx, dy, popBmp.Width, popBmp.Height);
                                painted = true;
                            }
                        }
                        catch { }
                        finally
                        {
                            if (popBmp != null) popBmp.Dispose();
                        }
                    }

                    if (painted)
                    {
                        int x1 = Math.Max(0, Math.Min(geom.ClientWidth, dx));
                        int y1 = Math.Max(0, Math.Min(geom.ClientHeight, dy));
                        int x2 = Math.Max(0, Math.Min(geom.ClientWidth, dx + w));
                        int y2 = Math.Max(0, Math.Min(geom.ClientHeight, dy + h));
                        int nx1 = Math.Max(0, Math.Min(999, (int)Math.Round(x1 * 1000.0 / geom.ClientWidth)));
                        int ny1 = Math.Max(0, Math.Min(999, (int)Math.Round(y1 * 1000.0 / geom.ClientHeight)));
                        int nx2 = Math.Max(0, Math.Min(999, (int)Math.Round(x2 * 1000.0 / geom.ClientWidth)));
                        int ny2 = Math.Max(0, Math.Min(999, (int)Math.Round(y2 * 1000.0 / geom.ClientHeight)));
                        infos.Add(new PopupOverlayInfo
                        {
                            Hwnd = pop.Hwnd,
                            Title = pop.Title,
                            ClassName = pop.ClassName,
                            ClientRect = new int[] { x1, y1, x2, y2 },
                            NormBounds = new int[] { nx1, ny1, nx2, ny2 }
                        });
                    }
                }
            }
            finally
            {
                if (g != null) g.Dispose();
            }
            return infos;
        }

        private static Bitmap TryCaptureWgcFullWindow(IntPtr hwnd)
        {
            IDirect3DDevice device = CreateCaptureDevice();
            try
            {
                var item = CreateItemForWindow(hwnd);
                if (item == null || item.Size.Width <= 0 || item.Size.Height <= 0) return null;
                using (var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(
                    device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, item.Size))
                using (var session = pool.CreateCaptureSession(item))
                {
                    try { session.IsCursorCaptureEnabled = false; } catch { }
                    try { session.IsBorderRequired = false; } catch { }
                    session.StartCapture();
                    var sw = Stopwatch.StartNew();
                    while (sw.ElapsedMilliseconds < 600)
                    {
                        if (!Win32.IsWindow(hwnd) || Win32.IsIconic(hwnd)) return null;
                        using (var frame = pool.TryGetNextFrame())
                        {
                            if (frame != null)
                            {
                                using (var soft = AwaitWinRt(SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface), 1500))
                                {
                                    return SoftwareBitmapToDrawingBitmap(soft);
                                }
                            }
                        }
                        Thread.Sleep(15);
                    }
                }
            }
            finally
            {
                var disp = device as IDisposable;
                if (disp != null) disp.Dispose();
            }
            return null;
        }

        private static Bitmap TryCapturePrintWindowFull(IntPtr hwnd, int w, int h)
        {
            var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                try
                {
                    bool ok = Win32.PrintWindow(hwnd, hdc, Win32.PW_RENDERFULLCONTENT);
                    if (!ok)
                    {
                        bmp.Dispose();
                        return null;
                    }
                }
                finally { g.ReleaseHdc(hdc); }
            }
            return bmp;
        }

        private static Bitmap TryCaptureWgcClient(IntPtr hwnd, WindowGeometry geom)
        {
            IDirect3DDevice device = CreateCaptureDevice();
            try
            {
                var item = CreateItemForWindow(hwnd);
                if (item == null || item.Size.Width <= 0 || item.Size.Height <= 0) return null;
                using (var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(
                    device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, item.Size))
                using (var session = pool.CreateCaptureSession(item))
                {
                    try { session.IsCursorCaptureEnabled = false; } catch { }
                    try { session.IsBorderRequired = false; } catch { }
                    session.StartCapture();
                    var sw = Stopwatch.StartNew();
                    while (sw.ElapsedMilliseconds < 1200)
                    {
                        if (Win32.IsIconic(hwnd)) return null;
                        using (var frame = pool.TryGetNextFrame())
                        {
                            if (frame != null)
                            {
                                using (var soft = AwaitWinRt(SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface), 2000))
                                {
                                    using (var fullWinBmp = SoftwareBitmapToDrawingBitmap(soft))
                                    {
                                        // WGC captures the entire DWM window frame; crop precisely to the client area.
                                        int dx = Math.Max(0, geom.ClientLeft - geom.WindowLeft);
                                        int dy = Math.Max(0, geom.ClientTop - geom.WindowTop);
                                        int cw = Math.Min(geom.ClientWidth, fullWinBmp.Width - dx);
                                        int ch = Math.Min(geom.ClientHeight, fullWinBmp.Height - dy);
                                        if (cw <= 0 || ch <= 0)
                                        {
                                            return new Bitmap(fullWinBmp);
                                        }
                                        if (dx == 0 && dy == 0 && cw == fullWinBmp.Width && ch == fullWinBmp.Height)
                                        {
                                            return new Bitmap(fullWinBmp);
                                        }
                                        return fullWinBmp.Clone(new Rectangle(dx, dy, cw, ch), PixelFormat.Format32bppArgb);
                                    }
                                }
                            }
                        }
                        Thread.Sleep(15);
                    }
                }
            }
            finally
            {
                var disp = device as IDisposable;
                if (disp != null) disp.Dispose();
            }
            return null;
        }

        private static GraphicsCaptureItem CreateItemForWindow(IntPtr hwnd)
        {
            int initHr = RoInitialize(RO_INIT_MULTITHREADED);
            IntPtr hstr = IntPtr.Zero;
            IntPtr itemPtr = IntPtr.Zero;
            IGraphicsCaptureItemInterop factory = null;
            try
            {
                const string className = "Windows.Graphics.Capture.GraphicsCaptureItem";
                Marshal.ThrowExceptionForHR(WindowsCreateString(className, (uint)className.Length, out hstr));
                Guid interopIid = typeof(IGraphicsCaptureItemInterop).GUID;
                Marshal.ThrowExceptionForHR(RoGetActivationFactory(hstr, ref interopIid, out factory));
                Guid itemIid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
                Marshal.ThrowExceptionForHR(factory.CreateForWindow(hwnd, ref itemIid, out itemPtr));
                return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(itemPtr);
            }
            finally
            {
                if (itemPtr != IntPtr.Zero) Marshal.Release(itemPtr);
                if (factory != null) Marshal.ReleaseComObject(factory);
                if (hstr != IntPtr.Zero) WindowsDeleteString(hstr);
                if (initHr >= 0) RoUninitialize();
            }
        }

        private static IDirect3DDevice CreateCaptureDevice()
        {
            IntPtr d3dDevice = IntPtr.Zero;
            IntPtr immCtx = IntPtr.Zero;
            IntPtr dxgiDevice = IntPtr.Zero;
            IntPtr winrtDevice = IntPtr.Zero;
            try
            {
                uint fl;
                Marshal.ThrowExceptionForHR(D3D11CreateDevice(
                    IntPtr.Zero, D3D_DRIVER_TYPE_HARDWARE, IntPtr.Zero, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    IntPtr.Zero, 0, D3D11_SDK_VERSION, out d3dDevice, out fl, out immCtx));
                Guid dxgiIid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
                Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d3dDevice, ref dxgiIid, out dxgiDevice));
                Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice, out winrtDevice));
                return (IDirect3DDevice)Marshal.GetObjectForIUnknown(winrtDevice);
            }
            finally
            {
                if (winrtDevice != IntPtr.Zero) Marshal.Release(winrtDevice);
                if (dxgiDevice != IntPtr.Zero) Marshal.Release(dxgiDevice);
                if (immCtx != IntPtr.Zero) Marshal.Release(immCtx);
                if (d3dDevice != IntPtr.Zero) Marshal.Release(d3dDevice);
            }
        }

        private static unsafe Bitmap SoftwareBitmapToDrawingBitmap(SoftwareBitmap soft)
        {
            SoftwareBitmap bgra = soft.BitmapPixelFormat == BitmapPixelFormat.Bgra8
                ? soft
                : SoftwareBitmap.Convert(soft, BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
            bool disposeConverted = !ReferenceEquals(bgra, soft);
            try
            {
                int w = bgra.PixelWidth;
                int h = bgra.PixelHeight;
                var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                try
                {
                    using (var buffer = bgra.LockBuffer(BitmapBufferAccessMode.Read))
                    using (var reference = buffer.CreateReference())
                    {
                        byte* srcPtr;
                        uint cap;
                        ((IMemoryBufferByteAccess)reference).GetBuffer(out srcPtr, out cap);
                        var plane = buffer.GetPlaneDescription(0);
                        int rowBytes = Math.Min(Math.Abs(data.Stride), plane.Stride);
                        for (int y = 0; y < h; y++)
                        {
                            byte* s = srcPtr + plane.StartIndex + y * plane.Stride;
                            byte* d = (byte*)data.Scan0 + y * data.Stride;
                            System.Buffer.MemoryCopy(s, d, rowBytes, rowBytes);
                        }
                    }
                }
                finally { bmp.UnlockBits(data); }
                return bmp;
            }
            finally
            {
                if (disposeConverted) bgra.Dispose();
            }
        }

        private static Bitmap TryCapturePrintWindow(IntPtr hwnd, int w, int h)
        {
            var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                try
                {
                    bool ok = Win32.PrintWindow(hwnd, hdc, Win32.PW_CLIENTONLY | Win32.PW_RENDERFULLCONTENT);
                    if (!ok)
                    {
                        bmp.Dispose();
                        return null;
                    }
                }
                finally { g.ReleaseHdc(hdc); }
            }
            return bmp;
        }

        private static unsafe double ComputeAverageLuma(Bitmap bmp)
        {
            try
            {
                var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int stepX = Math.Max(1, bmp.Width / 32);
                    int stepY = Math.Max(1, bmp.Height / 32);
                    byte* basePtr = (byte*)data.Scan0;
                    double sum = 0;
                    int count = 0;
                    for (int y = 0; y < bmp.Height; y += stepY)
                    {
                        byte* row = basePtr + y * data.Stride;
                        for (int x = 0; x < bmp.Width; x += stepX)
                        {
                            int off = x * 4;
                            // BGRA -> Rec.601 luma
                            sum += 0.114 * row[off] + 0.587 * row[off + 1] + 0.299 * row[off + 2];
                            count++;
                        }
                    }
                    return count > 0 ? sum / count : 255.0;
                }
                finally { bmp.UnlockBits(data); }
            }
            catch { return 255.0; }
        }

        private static unsafe void InvertForDarkModeOcr(Bitmap bmp)
        {
            try
            {
                var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
                try
                {
                    byte* basePtr = (byte*)data.Scan0;
                    int w = bmp.Width;
                    int h = bmp.Height;
                    for (int y = 0; y < h; y++)
                    {
                        byte* row = basePtr + y * data.Stride;
                        for (int x = 0; x < w; x++)
                        {
                            int off = x * 4;
                            // Invert dark UI (light text on dark bg -> dark text on white bg) + gentle contrast boost
                            int b = 255 - row[off];
                            int g = 255 - row[off + 1];
                            int r = 255 - row[off + 2];
                            b = Math.Max(0, Math.Min(255, (int)((b - 128) * 1.15 + 128)));
                            g = Math.Max(0, Math.Min(255, (int)((g - 128) * 1.15 + 128)));
                            r = Math.Max(0, Math.Min(255, (int)((r - 128) * 1.15 + 128)));
                            row[off] = (byte)b;
                            row[off + 1] = (byte)g;
                            row[off + 2] = (byte)r;
                            row[off + 3] = 255;
                        }
                    }
                }
                finally { bmp.UnlockBits(data); }
            }
            catch { }
        }

        private static unsafe bool IsBlankBitmap(Bitmap bmp)
        {
            try
            {
                var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int stepX = Math.Max(1, bmp.Width / 32);
                    int stepY = Math.Max(1, bmp.Height / 32);
                    byte* basePtr = (byte*)data.Scan0;
                    for (int y = 0; y < bmp.Height; y += stepY)
                    {
                        byte* row = basePtr + y * data.Stride;
                        for (int x = 0; x < bmp.Width; x += stepX)
                        {
                            int off = x * 4;
                            if (row[off] > 2 || row[off + 1] > 2 || row[off + 2] > 2) return false;
                        }
                    }
                    return true;
                }
                finally { bmp.UnlockBits(data); }
            }
            catch { return false; }
        }

        /// <summary>
        /// Zero-dependency Windows built-in WinRT OCR (Windows.Media.Ocr).
        /// Returns RefEntry list with client-relative bounding boxes.
        /// </summary>
        public static List<RefEntry> RunWinRtOcr(Bitmap clientBmp, string query, int startIndex, int maxItems, out string ocrLang)
        {
            var items = new List<RefEntry>();
            var engine = GetOcrEngine();
            ocrLang = _ocrLanguage;
            if (engine == null || clientBmp == null) return items;

            string q = string.IsNullOrWhiteSpace(query) ? null : query.Trim().ToLowerInvariant();
            int maxDim = Math.Max(clientBmp.Width, clientBmp.Height);
            double desiredScale = maxDim < 1000 ? 2.0 : (maxDim < 2000 ? 1.5 : 1.0);
            uint maxOcrDim = 2600;
            try { maxOcrDim = Math.Max(1600u, OcrEngine.MaxImageDimension); } catch { }
            double scale = desiredScale;
            if (maxDim * scale > maxOcrDim)
                scale = Math.Max(1.0, (maxOcrDim - 4) / (double)maxDim);

            bool darkUi = ComputeAverageLuma(clientBmp) < 115.0;
            Bitmap ocrBmp = clientBmp;
            bool disposeOcrBmp = false;
            if (scale > 1.01 || darkUi)
            {
                int nw = Math.Max(1, (int)Math.Round(clientBmp.Width * scale));
                int nh = Math.Max(1, (int)Math.Round(clientBmp.Height * scale));
                ocrBmp = new Bitmap(nw, nh, PixelFormat.Format32bppArgb);
                disposeOcrBmp = true;
                using (var g = Graphics.FromImage(ocrBmp))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.DrawImage(clientBmp, 0, 0, nw, nh);
                }
                if (darkUi)
                {
                    InvertForDarkModeOcr(ocrBmp);
                }
            }
            try
            {
            using (var soft = DrawingBitmapToSoftwareBitmap(ocrBmp))
            {
                var result = AwaitWinRt(engine.RecognizeAsync(soft), 4000);
                if (result == null || result.Lines == null) return items;

                int idx = startIndex;
                foreach (var line in result.Lines)
                {
                    if (items.Count >= maxItems) break;
                    string text = NormalizeOcrLineText(line);
                    if (string.IsNullOrEmpty(text)) continue;
                    if (q != null && !text.ToLowerInvariant().Contains(q)) continue;

                    double minX = double.MaxValue, minY = double.MaxValue, maxX = 0, maxY = 0;
                    foreach (var w in line.Words)
                    {
                        var r = w.BoundingRect;
                        if (r.X < minX) minX = r.X;
                        if (r.Y < minY) minY = r.Y;
                        if (r.X + r.Width > maxX) maxX = r.X + r.Width;
                        if (r.Y + r.Height > maxY) maxY = r.Y + r.Height;
                    }
                    if (maxX <= minX || maxY <= minY) continue;
                    int x1 = (int)Math.Round(minX / scale), y1 = (int)Math.Round(minY / scale);
                    int x2 = (int)Math.Round(maxX / scale), y2 = (int)Math.Round(maxY / scale);
                    string refId = "@c" + (idx++);
                    items.Add(new RefEntry
                    {
                        RefId = refId,
                        Source = "ocr",
                        Role = "OcrText",
                        Name = text.Length <= 80 ? text : text.Substring(0, 79) + "…",
                        Value = null,
                        Enabled = true,
                        Interactive = true,
                        Patterns = new string[0],
                        ClientRect = new int[] { x1, y1, x2, y2 },
                        ClientCenter = new int[] { (x1 + x2) / 2, (y1 + y2) / 2 },
                        LiveElement = null
                    });
                }
            }
            }
            finally
            {
                if (disposeOcrBmp) ocrBmp.Dispose();
            }
            return items;
        }

        private static bool IsCjkChar(char c)
        {
            return (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFFEF);
        }

        private static string NormalizeOcrLineText(OcrLine line)
        {
            if (line == null || line.Words == null || line.Words.Count == 0)
                return line != null && line.Text != null ? line.Text.Trim() : "";
            var sb = new System.Text.StringBuilder();
            for (int i = 0; i < line.Words.Count; i++)
            {
                string w = (line.Words[i].Text ?? "").Trim();
                if (w.Length == 0) continue;
                if (sb.Length > 0)
                {
                    char prev = sb[sb.Length - 1];
                    char next = w[0];
                    if (!IsCjkChar(prev) && !IsCjkChar(next)) sb.Append(' ');
                }
                sb.Append(w);
            }
            return sb.ToString();
        }

        private static unsafe SoftwareBitmap DrawingBitmapToSoftwareBitmap(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            var soft = new SoftwareBitmap(BitmapPixelFormat.Bgra8, w, h, BitmapAlphaMode.Premultiplied);
            var srcData = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
            try
            {
                using (var buf = soft.LockBuffer(BitmapBufferAccessMode.Write))
                using (var reference = buf.CreateReference())
                {
                    byte* dstPtr;
                    uint cap;
                    ((IMemoryBufferByteAccess)reference).GetBuffer(out dstPtr, out cap);
                    var plane = buf.GetPlaneDescription(0);
                    int rowBytes = Math.Min(Math.Abs(srcData.Stride), plane.Stride);
                    for (int y = 0; y < h; y++)
                    {
                        byte* s = (byte*)srcData.Scan0 + y * srcData.Stride;
                        byte* d = dstPtr + plane.StartIndex + y * plane.Stride;
                        System.Buffer.MemoryCopy(s, d, rowBytes, rowBytes);
                    }
                }
            }
            finally { bmp.UnlockBits(srcData); }
            return soft;
        }

        public static Dictionary<string, object> EncodeScreenshot(
            Bitmap fullClientBmp,
            WindowSnapshot snap,
            List<object> regionArg,
            bool regionNormalized,
            int maxWidth,
            string format,
            int quality,
            bool annotate,
            List<RefEntry> itemsForAnnotate)
        {
            int clientW = fullClientBmp.Width;
            int clientH = fullClientBmp.Height;
            int ox = 0, oy = 0, regW = clientW, regH = clientH;

            Bitmap work = fullClientBmp;
            bool disposeWork = false;
            if (regionArg != null && regionArg.Count == 4)
            {
                double r0 = Convert.ToDouble(regionArg[0]);
                double r1 = Convert.ToDouble(regionArg[1]);
                double r2 = Convert.ToDouble(regionArg[2]);
                double r3 = Convert.ToDouble(regionArg[3]);
                int rx = regionNormalized ? (int)Math.Round(r0 * clientW / 1000.0) : (int)Math.Round(r0);
                int ry = regionNormalized ? (int)Math.Round(r1 * clientH / 1000.0) : (int)Math.Round(r1);
                int rw = regionNormalized ? (int)Math.Round(r2 * clientW / 1000.0) : (int)Math.Round(r2);
                int rh = regionNormalized ? (int)Math.Round(r3 * clientH / 1000.0) : (int)Math.Round(r3);
                ox = Math.Max(0, Math.Min(clientW - 1, rx));
                oy = Math.Max(0, Math.Min(clientH - 1, ry));
                regW = Math.Max(1, Math.Min(clientW - ox, rw));
                regH = Math.Max(1, Math.Min(clientH - oy, rh));
                work = fullClientBmp.Clone(new Rectangle(ox, oy, regW, regH), PixelFormat.Format32bppArgb);
                disposeWork = true;
            }

            Bitmap resized = work;
            bool disposeResized = false;
            try
            {
                int targetMax = maxWidth < 0 ? (regionArg != null ? 0 : 1600) : maxWidth;
                if (targetMax >= 200 && targetMax < Math.Max(work.Width, work.Height))
                {
                    double ratio = targetMax / (double)Math.Max(work.Width, work.Height);
                    int nw = Math.Max(1, (int)Math.Round(work.Width * ratio));
                    int nh = Math.Max(1, (int)Math.Round(work.Height * ratio));
                    resized = new Bitmap(nw, nh, PixelFormat.Format32bppArgb);
                    disposeResized = true;
                    using (var g = Graphics.FromImage(resized))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.DrawImage(work, 0, 0, nw, nh);
                    }
                }

                double scaleX = regW > 0 ? resized.Width / (double)regW : 1.0;
                double scaleY = regH > 0 ? resized.Height / (double)regH : 1.0;

                if (snap != null)
                {
                    snap.ShotWidth = resized.Width;
                    snap.ShotHeight = resized.Height;
                    snap.OffsetX = ox;
                    snap.OffsetY = oy;
                    snap.RegionW = regW;
                    snap.RegionH = regH;
                    snap.ScaleX = scaleX;
                    snap.ScaleY = scaleY;
                }

                Bitmap finalBmp = resized;
                bool disposeFinal = false;
                if (annotate && itemsForAnnotate != null && itemsForAnnotate.Count > 0)
                {
                    finalBmp = new Bitmap(resized);
                    disposeFinal = true;
                    DrawSetOfMark(finalBmp, itemsForAnnotate, ox, oy, scaleX, scaleY);
                }

                try
                {
                    string fmt = (format ?? "jpeg").Trim().ToLowerInvariant();
                    byte[] raw;
                    string mimeType;
                    using (var ms = new MemoryStream())
                    {
                        if (fmt == "png")
                        {
                            finalBmp.Save(ms, ImageFormat.Png);
                            mimeType = "image/png";
                        }
                        else
                        {
                            int q = Math.Max(40, Math.Min(95, quality <= 0 ? 85 : quality));
                            var encoder = ImageCodecInfo.GetImageEncoders().FirstOrDefault(c => c.FormatID == ImageFormat.Jpeg.Guid);
                            if (encoder != null)
                            {
                                var ep = new EncoderParameters(1);
                                ep.Param[0] = new EncoderParameter(Encoder.Quality, (long)q);
                                finalBmp.Save(ms, encoder, ep);
                            }
                            else
                            {
                                finalBmp.Save(ms, ImageFormat.Jpeg);
                            }
                            mimeType = "image/jpeg";
                        }
                        raw = ms.ToArray();
                    }
                    string b64 = Convert.ToBase64String(raw);
                    bool isRegionCrop = regionArg != null && regionArg.Count == 4;
                    int[] regionNormBounds = null;
                    if (isRegionCrop && clientW > 0 && clientH > 0)
                    {
                        regionNormBounds = new int[]
                        {
                            Math.Max(0, Math.Min(999, (int)Math.Round(ox * 1000.0 / clientW))),
                            Math.Max(0, Math.Min(999, (int)Math.Round(oy * 1000.0 / clientH))),
                            Math.Max(0, Math.Min(999, (int)Math.Round((ox + regW) * 1000.0 / clientW))),
                            Math.Max(0, Math.Min(999, (int)Math.Round((oy + regH) * 1000.0 / clientH)))
                        };
                    }
                    return new Dictionary<string, object>
                    {
                        { "width", finalBmp.Width },
                        { "height", finalBmp.Height },
                        { "clientWidth", clientW },
                        { "clientHeight", clientH },
                        { "offset", new int[] { ox, oy } },
                        { "regionSize", new int[] { regW, regH } },
                        { "isRegionCrop", isRegionCrop },
                        { "regionNormBounds", regionNormBounds },
                        { "scaleX", Math.Round(scaleX, 6) },
                        { "scaleY", Math.Round(scaleY, 6) },
                        { "mimeType", mimeType },
                        { "bytes", raw.Length },
                        { "b64Bytes", b64.Length },
                        { "imageB64", b64 }
                    };
                }
                finally
                {
                    if (disposeFinal) finalBmp.Dispose();
                }
            }
            finally
            {
                if (disposeResized) resized.Dispose();
                if (disposeWork) work.Dispose();
            }
        }

        private static void DrawSetOfMark(Bitmap canvas, List<RefEntry> items, int ox, int oy, double sx, double sy)
        {
            using (var g = Graphics.FromImage(canvas))
            using (var font = new Font("Segoe UI", 9f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var uiaPen = new Pen(Color.FromArgb(220, 38, 38), 2f))
            using (var ocrPen = new Pen(Color.FromArgb(37, 99, 235), 2f))
            using (var uiaBrush = new SolidBrush(Color.FromArgb(220, 38, 38)))
            using (var ocrBrush = new SolidBrush(Color.FromArgb(37, 99, 235)))
            using (var white = new SolidBrush(Color.White))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                int w = canvas.Width, h = canvas.Height;
                foreach (var it in items)
                {
                    if (it.ClientRect == null || it.ClientRect.Length != 4) continue;
                    int x1 = (int)Math.Round((it.ClientRect[0] - ox) * sx);
                    int y1 = (int)Math.Round((it.ClientRect[1] - oy) * sy);
                    int x2 = (int)Math.Round((it.ClientRect[2] - ox) * sx);
                    int y2 = (int)Math.Round((it.ClientRect[3] - oy) * sy);
                    if (x2 <= 0 || y2 <= 0 || x1 >= w || y1 >= h) continue;
                    x1 = Math.Max(0, x1); y1 = Math.Max(0, y1);
                    x2 = Math.Min(w - 1, x2); y2 = Math.Min(h - 1, y2);
                    if (x2 - x1 < 4 || y2 - y1 < 4) continue;

                    bool isUia = it.Source == "uia";
                    g.DrawRectangle(isUia ? uiaPen : ocrPen, x1, y1, x2 - x1, y2 - y1);
                    string tag = it.RefId.StartsWith("@") ? it.RefId.Substring(1) : it.RefId;
                    var sz = g.MeasureString(tag, font);
                    int tw = Math.Max(18, (int)Math.Ceiling(sz.Width) + 4);
                    int th = Math.Max(13, (int)Math.Ceiling(sz.Height));
                    int bx = Math.Min(Math.Max(0, x1), Math.Max(0, w - tw));
                    int by = y1 >= th ? y1 - th : y1;
                    g.FillRectangle(isUia ? uiaBrush : ocrBrush, bx, by, tw, th);
                    g.DrawString(tag, font, white, bx + 2, by);
                }
            }
        }
    }
}
