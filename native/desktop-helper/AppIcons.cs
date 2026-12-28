using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace PiDesktop.Helper
{
    /// <summary>
    /// Zero-NuGet Windows application icon extractor (.NET Framework 4.8, C# 5.0 compatible).
    /// Supports both classic Win32 executables and packaged UWP/MSIX StartApps (shell:AppsFolder\AUMID)
    /// via IShellItemImageFactory + GetDIBits (preserving full alpha transparency) with ExtractAssociatedIcon fallback.
    /// </summary>
    internal static class AppIcons
    {
        private static readonly object CacheLock = new object();
        private static readonly Dictionary<string, string> Cache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private const int MaxCacheEntries = 256;
        private const int DefaultIconSize = 48;

        public static string ExtractIconDataUrl(string exePath, string appId, int size = DefaultIconSize)
        {
            string target = ResolveIconTarget(exePath, appId);
            if (string.IsNullOrEmpty(target)) return null;

            string cacheKey = size + "|" + target;
            lock (CacheLock)
            {
                string cached;
                if (Cache.TryGetValue(cacheKey, out cached)) return cached;
            }

            string result = ExtractUncached(target, exePath, size);

            lock (CacheLock)
            {
                if (Cache.Count >= MaxCacheEntries) Cache.Clear();
                Cache[cacheKey] = result;
            }
            return result;
        }

        private static string ResolveIconTarget(string exePath, string appId)
        {
            if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath)) return exePath;
            if (!string.IsNullOrEmpty(appId))
            {
                if (appId.StartsWith(@"shell:AppsFolder\", StringComparison.OrdinalIgnoreCase)) return appId;
                if (appId.Contains("!") || appId.Contains("{")) return @"shell:AppsFolder\" + appId;
                if (File.Exists(appId)) return appId;
            }
            return null;
        }

        private static string ExtractUncached(string target, string exePath, int size)
        {
            // Shell COM APIs (IShellItemImageFactory) require an STA apartment for packaged/shell items.
            string dataUrl = RunOnSta<string>(delegate
            {
                Bitmap bmp = null;
                try
                {
                    bmp = TryShellBitmap(target, size);
                    if (bmp == null && !string.IsNullOrEmpty(exePath) && File.Exists(exePath))
                    {
                        bmp = TryExecutableBitmap(exePath, size);
                    }
                    if (bmp == null) return null;
                    return EncodePngDataUrl(bmp, size);
                }
                catch
                {
                    return null;
                }
                finally
                {
                    if (bmp != null) bmp.Dispose();
                }
            }, 1500);

            return dataUrl;
        }

        private static T RunOnSta<T>(Func<T> work, int timeoutMs)
        {
            if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA)
            {
                try { return work(); }
                catch { return default(T); }
            }

            T result = default(T);
            var done = new ManualResetEventSlim(false);
            var thread = new Thread((ThreadStart)delegate
            {
                try { result = work(); }
                catch { result = default(T); }
                finally { done.Set(); }
            });
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            done.Wait(timeoutMs);
            return result;
        }

        private static string EncodePngDataUrl(Bitmap source, int maxSize)
        {
            Bitmap output = source;
            bool ownsOutput = false;
            try
            {
                if (source.Width != maxSize || source.Height != maxSize)
                {
                    output = ScaleBitmap(source, maxSize);
                    ownsOutput = true;
                }
                using (var ms = new MemoryStream())
                {
                    output.Save(ms, ImageFormat.Png);
                    byte[] bytes = ms.ToArray();
                    if (bytes.Length == 0 || bytes.Length > 24 * 1024) return null;
                    return "data:image/png;base64," + Convert.ToBase64String(bytes);
                }
            }
            finally
            {
                if (ownsOutput && output != null) output.Dispose();
            }
        }

        private static Bitmap ScaleBitmap(Bitmap source, int size)
        {
            var dst = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
            try
            {
                using (var g = Graphics.FromImage(dst))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.Clear(Color.Transparent);
                    g.CompositingMode = CompositingMode.SourceOver;
                    g.DrawImage(source, new Rectangle(0, 0, size, size));
                }
                return dst;
            }
            catch
            {
                dst.Dispose();
                throw;
            }
        }

        private static Bitmap TryExecutableBitmap(string path, int size)
        {
            try
            {
                using (var icon = Icon.ExtractAssociatedIcon(path))
                {
                    if (icon == null) return null;
                    using (var raw = icon.ToBitmap())
                    {
                        return ScaleBitmap(raw, size);
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        private static Bitmap TryShellBitmap(string parsingName, int size)
        {
            Guid iid = typeof(IShellItemImageFactory).GUID;
            IShellItemImageFactory factory;
            int hr = SHCreateItemFromParsingName(parsingName, IntPtr.Zero, ref iid, out factory);
            if (hr < 0 || factory == null) return null;
            try
            {
                IntPtr hBitmap;
                var reqSize = new NativeSize { cx = size, cy = size };
                // 0x05 = SIIGBF_BIGGERSIZEOK (0x01) | SIIGBF_ICONONLY (0x04)
                if (factory.GetImage(reqSize, 0x05, out hBitmap) < 0 || hBitmap == IntPtr.Zero) return null;
                try
                {
                    return CopyAlphaBitmap(hBitmap);
                }
                finally
                {
                    DeleteObject(hBitmap);
                }
            }
            catch
            {
                return null;
            }
            finally
            {
                try { Marshal.FinalReleaseComObject(factory); } catch { }
            }
        }

        private static Bitmap CopyAlphaBitmap(IntPtr hBitmap)
        {
            int w, h;
            using (var probe = Image.FromHbitmap(hBitmap))
            {
                w = probe.Width;
                h = probe.Height;
            }
            if (w <= 0 || h <= 0) return null;

            var bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
            try
            {
                var rect = new Rectangle(0, 0, w, h);
                var data = bmp.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
                try
                {
                    var bmi = new BitmapInfo
                    {
                        biSize = 40,
                        biWidth = w,
                        biHeight = -h, // top-down DIB
                        biPlanes = 1,
                        biBitCount = 32,
                        biCompression = 0
                    };
                    IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
                    if (dc == IntPtr.Zero) throw new InvalidOperationException("CreateCompatibleDC failed");
                    try
                    {
                        int rows = GetDIBits(dc, hBitmap, 0, (uint)h, data.Scan0, ref bmi, 0);
                        if (rows != h) throw new InvalidOperationException("GetDIBits failed");
                    }
                    finally
                    {
                        DeleteDC(dc);
                    }
                }
                finally
                {
                    bmp.UnlockBits(data);
                }
                return bmp;
            }
            catch
            {
                bmp.Dispose();
                throw;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeSize
        {
            public int cx;
            public int cy;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BitmapInfo
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
            public uint bmiColors;
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
        private static extern int SHCreateItemFromParsingName(
            string pszPath,
            IntPtr pbc,
            ref Guid riid,
            [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern int GetDIBits(
            IntPtr hdc,
            IntPtr hbm,
            uint start,
            uint cLines,
            IntPtr lpvBits,
            ref BitmapInfo lpbmi,
            uint usage);

        [ComImport]
        [Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellItemImageFactory
        {
            [PreserveSig]
            int GetImage(NativeSize size, uint flags, out IntPtr phbm);
        }
    }
}
