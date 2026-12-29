using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

namespace PiDesktop.Helper
{
    internal static class Program
    {
        private const string ReadyMarker = "__DESKTOP_READY__";
        private static string _dpiMode = "none";
        private static ActivityMonitor _activity;
        private static AccessibilityEngine _ax;
        private static InputEngine _input;
        private static IntPtr _borrowedFromHwnd = IntPtr.Zero;
        private static IntPtr _lastL1TargetHwnd = IntPtr.Zero;

        [MTAThread]
        public static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            _dpiMode = Win32.EnableDpiAwareness();

            _activity = new ActivityMonitor();
            _ax = new AccessibilityEngine();
            _input = new InputEngine(_activity);

            // One-shot health probe CLI flag
            if (args != null && args.Length > 0 && args[0] == "--capabilities")
            {
                Console.WriteLine(Json.Stringify(BuildCapabilities()));
                Cleanup();
                return 0;
            }

            try
            {
                var readyPayload = BuildCapabilities();
                Console.WriteLine(ReadyMarker + Json.Stringify(readyPayload));
                Console.Out.Flush();

                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;

                    object reqId = null;
                    try
                    {
                        var req = Json.ParseObject(line);
                        req.TryGetValue("id", out reqId);
                        string op = Args.Str(req, "op", "");
                        var opArgs = req.ContainsKey("args") && req["args"] is Dictionary<string, object>
                            ? (Dictionary<string, object>)req["args"]
                            : new Dictionary<string, object>();

                        if (op == "shutdown")
                        {
                            WriteResp(reqId, true, new Dictionary<string, object> { { "ok", true } }, null, null);
                            break;
                        }

                        var data = Dispatch(op, opArgs);
                        bool ok = !data.ContainsKey("ok") || !Equals(data["ok"], false);
                        string err = ok ? null : Args.Str(data, "error");
                        string errCode = ok ? null : Args.Str(data, "code");
                        WriteResp(reqId, ok, data, err, errCode);
                    }
                    catch (HelperFailure hf)
                    {
                        var data = hf.Extra != null ? new Dictionary<string, object>(hf.Extra) : new Dictionary<string, object>();
                        data["ok"] = false;
                        data["code"] = hf.Code;
                        data["error"] = hf.Message;
                        WriteResp(reqId, false, data, hf.Message, hf.Code);
                    }
                    catch (Exception ex)
                    {
                        string msg = ex.GetType().Name + ": " + ex.Message;
                        WriteResp(reqId, false, new Dictionary<string, object> { { "ok", false }, { "code", "NATIVE_ERROR" }, { "error", msg } }, msg, "NATIVE_ERROR");
                    }
                }
            }
            finally
            {
                Cleanup();
            }
            return 0;
        }

        private static void Cleanup()
        {
            try { if (_input != null) _input.Held.ReleaseAll(); } catch { }
            try { if (_ax != null) _ax.Dispose(); } catch { }
            try { if (_activity != null) _activity.Dispose(); } catch { }
        }

        private static void WriteResp(object id, bool ok, Dictionary<string, object> data, string error, string code)
        {
            var resp = new Dictionary<string, object>
            {
                { "id", id },
                { "ok", ok },
                { "data", data },
                { "error", error },
                { "code", code }
            };
            Console.WriteLine(Json.Stringify(resp));
            Console.Out.Flush();
        }

        private static Dictionary<string, object> BuildCapabilities()
        {
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "pid", Process.GetCurrentProcess().Id },
                { "engine", "pidesktop-native-net48" },
                { "dpiMode", _dpiMode },
                { "wgcSupported", CaptureAndOcr.IsWgcSupported() },
                { "ocrLanguages", CaptureAndOcr.AvailableOcrLanguages() },
                { "rawInputMonitor", _activity != null && _activity.Available },
                { "sessionLocked", Win32.IsDesktopLocked() }
            };
        }

        private static Dictionary<string, object> Dispatch(string op, Dictionary<string, object> args)
        {
            switch (op)
            {
                case "ping":
                case "capabilities":
                    return BuildCapabilities();
                case "apps":
                    return OpApps(args);
                case "resolve_app":
                    return Apps.ResolveAppTarget(args);
                case "capture_preview":
                    return OpCapturePreview(args);
                case "observe":
                    return OpObserve(args);
                case "act":
                    return OpAct(args);
                case "window":
                    return OpWindow(args);
                case "wait":
                    return OpWait(args);
                case "take_activity":
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "events", _activity.TakeWindowActivity() }
                    };
                case "release_inputs":
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "released", _input.Held.ReleaseAll() }
                    };
                case "restore_focus":
                    return OpRestoreFocus();
                default:
                    throw new HelperFailure("UNKNOWN_OP", "未知操作: " + op);
            }
        }

        private static Dictionary<string, object> OpRestoreFocus()
        {
            IntPtr from = _borrowedFromHwnd;
            IntPtr target = _lastL1TargetHwnd;
            _borrowedFromHwnd = IntPtr.Zero;
            _lastL1TargetHwnd = IntPtr.Zero;

            if (from == IntPtr.Zero || !Win32.IsWindow(from) || !Win32.IsWindowVisible(from) || Win32.IsIconic(from))
                return new Dictionary<string, object> { { "ok", true }, { "restored", false }, { "reason", "none" } };

            IntPtr fgNow = Win32.GetForegroundWindow();
            if (fgNow == from || Win32.SameApp(fgNow, from))
                return new Dictionary<string, object> { { "ok", true }, { "restored", false }, { "reason", "already_foreground" } };

            // Only return focus when the foreground is still the app L1 pulled to front; never fight manual user switches!
            if (fgNow != IntPtr.Zero && target != IntPtr.Zero && !Win32.SameApp(fgNow, target))
                return new Dictionary<string, object> { { "ok", true }, { "restored", false }, { "reason", "user_switched_window" } };

            if (_activity != null && _activity.Available && _activity.HumanIdleMs(false) < 400)
                return new Dictionary<string, object> { { "ok", true }, { "restored", false }, { "reason", "user_active" } };

            bool ok = Apps.ActivateForeground(from, null, checkGap: false);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "restored", ok },
                { "hwnd", from.ToInt64() },
                { "title", Win32.SafeWindowTitle(from) }
            };
        }

        private static Dictionary<string, object> OpApps(Dictionary<string, object> args)
        {
            string action = Args.Str(args, "action", "list").ToLowerInvariant();
            if (action == "list")
            {
                return Apps.ListRunningApps(Args.Str(args, "query"));
            }
            if (action == "find")
            {
                return Apps.FindInstalledApps(Args.Str(args, "query"), Args.Int(args, "limit", 30));
            }
            if (action == "launch")
            {
                string target = Args.Str(args, "app") ?? Args.Str(args, "appId") ?? Args.Str(args, "query");
                return Apps.LaunchApp(target, Args.Str(args, "arguments"), Args.Int(args, "waitMs", 2500), _activity);
            }
            throw new HelperFailure("INVALID_ARGUMENT", "unsupported apps action: " + action);
        }

        private static Dictionary<string, object> OpWindow(Dictionary<string, object> args)
        {
            string action = Args.Str(args, "action", "").ToLowerInvariant();
            if (action == "release_inputs")
            {
                return new Dictionary<string, object>
                {
                    { "ok", true }, { "action", "release_inputs" }, { "released", _input.Held.ReleaseAll() }
                };
            }
            object winSel;
            if (!args.TryGetValue("window", out winSel) || winSel == null)
                throw new HelperFailure("INVALID_ARGUMENT", "window 参数必填");
            var matches = Apps.ResolveWindowMatches(winSel);
            var target = matches[0];
            var res = Apps.ControlWindow(target, action, args, _activity);
            IntPtr fgWin = Win32.GetForegroundWindow();
            res["foreground"] = fgWin == target.Hwnd || Win32.SameApp(fgWin, target.Hwnd);
            AttachMatches(res, matches);
            _activity.WatchWindow(target.Hwnd, target.Title);
            return res;
        }

        private static Dictionary<string, object> OpCapturePreview(Dictionary<string, object> args)
        {
            object winSel;
            if (!args.TryGetValue("window", out winSel) && !args.TryGetValue("hwnd", out winSel))
                throw new HelperFailure("INVALID_ARGUMENT", "window 或 hwnd 参数必填");
            List<WindowEntry> matches;
            try { matches = Apps.ResolveWindowMatches(winSel, 1); }
            catch (HelperFailure)
            {
                return new Dictionary<string, object> { { "ok", true }, { "closed", true } };
            }
            var win = matches[0];
            if (!Win32.IsWindow(win.Hwnd) || !Win32.IsWindowVisible(win.Hwnd))
            {
                return new Dictionary<string, object> { { "ok", true }, { "closed", true }, { "hwnd", win.Hwnd.ToInt64() } };
            }
            if (Win32.IsIconic(win.Hwnd))
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "minimized", true },
                    { "hwnd", win.Hwnd.ToInt64() },
                    { "title", Win32.SafeWindowTitle(win.Hwnd) },
                    { "appName", win.AppName }
                };
            }
            var geom = Win32.ReadGeometry(win.Hwnd);
            var captured = CaptureAndOcr.CaptureWindowBackgroundOnly(win.Hwnd, geom);
            if (captured == null || captured.FullClientBitmap == null)
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "unavailable", true },
                    { "hwnd", win.Hwnd.ToInt64() },
                    { "title", Win32.SafeWindowTitle(win.Hwnd) },
                    { "appName", win.AppName }
                };
            }
            try
            {
                int maxWidth = Math.Max(200, Math.Min(960, Args.Int(args, "maxWidth", 540)));
                int quality = Math.Max(45, Math.Min(90, Args.Int(args, "quality", 68)));
                var encoded = CaptureAndOcr.EncodeScreenshot(captured.FullClientBitmap, null, null, false, maxWidth, "jpeg", quality, false, null);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "hwnd", win.Hwnd.ToInt64() },
                    { "title", Win32.SafeWindowTitle(win.Hwnd) },
                    { "appName", win.AppName },
                    { "captureMode", captured.Mode },
                    { "width", encoded["width"] },
                    { "height", encoded["height"] },
                    { "clientWidth", geom.ClientWidth },
                    { "clientHeight", geom.ClientHeight },
                    { "mimeType", encoded["mimeType"] },
                    { "imageB64", encoded["imageB64"] }
                };
            }
            finally
            {
                captured.FullClientBitmap.Dispose();
            }
        }

        private static Dictionary<string, object> OpObserve(Dictionary<string, object> args)
        {
            object winSel;
            if (!args.TryGetValue("window", out winSel) || winSel == null)
                throw new HelperFailure("INVALID_ARGUMENT", "window 参数必填");
            var matches = Apps.ResolveWindowMatches(winSel);
            var win = matches[0];

            bool restored = false;
            if (Win32.IsIconic(win.Hwnd) && Args.Bool(args, "restoreIfMinimized", true))
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_SHOWNOACTIVATE);
                Apps.WaitRestored(win.Hwnd, 250);
                restored = true;
            }
            var geom = Win32.ReadGeometry(win.Hwnd);

            bool wantTree = Args.Bool(args, "tree", true);
            bool showDiff = Args.Bool(args, "showDiff", false);
            bool wantScreenshot = Args.Bool(args, "screenshot", false);
            bool annotate = Args.Bool(args, "annotate", false);
            string ocrMode = Args.Str(args, "ocr", "auto").ToLowerInvariant();
            string query = Args.Str(args, "query");
            int maxNodes = Math.Max(10, Math.Min(1000, Args.Int(args, "maxNodes", 160)));
            int maxDepth = Math.Max(1, Math.Min(40, Args.Int(args, "maxDepth", 14)));
            bool interactiveOnly = Args.Bool(args, "interactiveOnly", true);
            bool includeMenus = Args.Bool(args, "includeMenus", false);
            bool includeBounds = Args.Bool(args, "includeBounds", true);

            if (annotate) wantScreenshot = true;

            WindowSnapshot snap = null;
            string uiaError = null;
            int uiaBudgetMs = Math.Max(400, Math.Min(15000, Args.Int(args, "uiaTimeoutMs", 3500)));
            int uiaHardMs = Math.Max(uiaBudgetMs + 2500, Math.Min(20000, uiaBudgetMs + 2500));
            if (wantTree || annotate)
            {
                try
                {
                    snap = _ax.ObserveUiaWithTimeout(
                        win.Hwnd, geom, query, maxNodes, maxDepth,
                        interactiveOnly, includeMenus, includeBounds, showDiff,
                        uiaBudgetMs, uiaHardMs);
                }
                catch (Exception ex)
                {
                    uiaError = ex.Message;
                    snap = new WindowSnapshot
                    {
                        SnapshotId = Guid.NewGuid().ToString("N"),
                        Hwnd = win.Hwnd,
                        Geometry = geom,
                        Source = "none",
                        TimedOut = ex is TimeoutException,
                        RegionW = geom.ClientWidth,
                        RegionH = geom.ClientHeight
                    };
                }
            }
            else
            {
                snap = new WindowSnapshot
                {
                    SnapshotId = Guid.NewGuid().ToString("N"),
                    Hwnd = win.Hwnd,
                    Geometry = geom,
                    Source = "screenshot",
                    RegionW = geom.ClientWidth,
                    RegionH = geom.ClientHeight
                };
            }

            bool needOcr = ocrMode == "always" || (ocrMode == "auto" && (wantTree || annotate) && snap.Items.Count < 3);
            CaptureResult captured = null;
            string ocrLang = "";
            string ocrError = null;
            Dictionary<string, object> shotPayload = null;
            List<Dictionary<string, object>> popupsPayload = new List<Dictionary<string, object>>();

            if (wantScreenshot || needOcr)
            {
                captured = CaptureAndOcr.CaptureWindowBest(win.Hwnd, geom, _activity);
                if (captured.Restored) restored = true;
                geom = Win32.ReadGeometry(win.Hwnd);
                snap.Geometry = geom;

                if (captured.CompositedPopups != null && captured.CompositedPopups.Count > 0)
                {
                    foreach (var p in captured.CompositedPopups) popupsPayload.Add(p.ToDict());
                }

                try
                {
                    if (needOcr)
                    {
                        try
                        {
                            var ocrItems = CaptureAndOcr.RunWinRtOcr(captured.FullClientBitmap, query, snap.Items.Count + 1, Math.Max(1, maxNodes - snap.Items.Count), out ocrLang);
                            if (ocrItems.Count > 0)
                            {
                                var ocrLines = new List<string>();
                                foreach (var it in ocrItems)
                                {
                                    snap.Items.Add(it);
                                    snap.ByRef[it.RefId] = it;
                                    int nx = geom.ClientWidth > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(it.ClientCenter[0] * 1000.0 / geom.ClientWidth))) : 0;
                                    int ny = geom.ClientHeight > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(it.ClientCenter[1] * 1000.0 / geom.ClientHeight))) : 0;
                                    ocrLines.Add("- [" + it.RefId + "] OcrText " + Json.Quote(it.Name) + " @(" + nx + "," + ny + ")");
                                }
                                snap.Source = snap.Source == "uia" ? "uia+ocr" : "ocr";
                                string ocrBlock = string.Join("\n", ocrLines);
                                snap.TreeText = string.IsNullOrEmpty(snap.TreeText) ? ocrBlock : (snap.TreeText + "\n" + ocrBlock);
                            }
                        }
                        catch (Exception ex) { ocrError = ex.Message; }
                    }

                    if (wantScreenshot)
                    {
                        var regionArg = Args.List(args, "region");
                        bool regionNormalized = Args.Bool(args, "normalized", true);
                        int maxWidth = Args.NullableInt(args, "maxWidth") ?? -1;
                        string fmt = Args.Str(args, "format", "jpeg");
                        int quality = Args.Int(args, "quality", 85);
                        snap.IsRegionCrop = regionArg != null && regionArg.Count == 4;
                        shotPayload = CaptureAndOcr.EncodeScreenshot(
                            captured.FullClientBitmap, snap, regionArg, regionNormalized, maxWidth, fmt, quality, annotate, snap.Items);
                        shotPayload["captureMode"] = captured.Mode;
                        shotPayload["fgOk"] = captured.FgOk;
                        shotPayload["fgTitle"] = captured.FgTitle;
                    }
                }
                finally
                {
                    if (captured.FullClientBitmap != null) captured.FullClientBitmap.Dispose();
                }
            }
            else
            {
                // Even on tree-only observe, surface active same-process popups so the model knows a popover/menu is open
                try
                {
                    var popups = Win32.FindOwnedPopups(win.Hwnd, geom);
                    foreach (var p in popups)
                    {
                        int x1 = Math.Max(0, Math.Min(geom.ClientWidth, p.Rect.Left - geom.ClientLeft));
                        int y1 = Math.Max(0, Math.Min(geom.ClientHeight, p.Rect.Top - geom.ClientTop));
                        int x2 = Math.Max(0, Math.Min(geom.ClientWidth, p.Rect.Right - geom.ClientLeft));
                        int y2 = Math.Max(0, Math.Min(geom.ClientHeight, p.Rect.Bottom - geom.ClientTop));
                        int nx1 = geom.ClientWidth > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(x1 * 1000.0 / geom.ClientWidth))) : 0;
                        int ny1 = geom.ClientHeight > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(y1 * 1000.0 / geom.ClientHeight))) : 0;
                        int nx2 = geom.ClientWidth > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(x2 * 1000.0 / geom.ClientWidth))) : 0;
                        int ny2 = geom.ClientHeight > 0 ? Math.Max(0, Math.Min(999, (int)Math.Round(y2 * 1000.0 / geom.ClientHeight))) : 0;
                        popupsPayload.Add(new Dictionary<string, object>
                        {
                            { "hwnd", p.Hwnd.ToInt64() },
                            { "title", p.Title ?? "" },
                            { "class", p.ClassName ?? "" },
                            { "rect", new int[] { x1, y1, x2, y2 } },
                            { "normBounds", new int[] { nx1, ny1, nx2, ny2 } }
                        });
                    }
                }
                catch { }
            }

            _ax.StoreSnapshot(snap);
            _activity.WatchWindow(win.Hwnd, win.Title);
            string inputHint = ComputeInputHint(win, snap);

            var result = new Dictionary<string, object>
            {
                { "ok", true },
                { "snapshotId", snap.SnapshotId },
                { "hwnd", win.Hwnd.ToInt64() },
                { "title", Win32.SafeWindowTitle(win.Hwnd) },
                { "windowClass", win.ClassName ?? "" },
                { "frameworkId", snap.FrameworkId ?? "" },
                { "appId", win.AppId },
                { "appName", win.AppName },
                { "exePath", win.ExePath },
                { "bounds", geom.ToBoundsDict() },
                { "clientBounds", geom.ToClientBoundsDict() },
                { "dpi", (long)geom.Dpi },
                { "restored", restored },
                { "source", snap.Source },
                { "itemCount", snap.Items.Count },
                { "tree", snap.TreeText },
                { "truncated", snap.Truncated },
                { "uiaTimedOut", snap.TimedOut },
                { "hasUnreadable", snap.HasUnreadable },
                { "uiaError", uiaError },
                { "ocrLanguage", ocrLang },
                { "ocrError", ocrError },
                { "popups", popupsPayload },
                { "inputHint", inputHint },
                { "screenshot", shotPayload },
                { "activity", _activity.TakeWindowActivity() }
            };
            AttachMatches(result, matches);
            return result;
        }

        private static string ComputeInputHint(WindowEntry win, WindowSnapshot snap)
        {
            if (win == null || snap == null) return null;
            string fw = (snap.FrameworkId ?? "").Trim();
            string cls = (win.ClassName ?? "").Trim();
            string exe = "";
            try { exe = string.IsNullOrEmpty(win.ExePath) ? "" : Path.GetFileName(win.ExePath).ToLowerInvariant(); }
            catch { }

            string detected = null;
            if (exe == "wps.exe" || exe == "et.exe" || exe == "wpp.exe" || exe == "wpsoffice.exe" ||
                string.Equals(cls, "OpusApp", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(cls, "XLMAIN", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(cls, "PPTFrameClass", StringComparison.OrdinalIgnoreCase))
            {
                detected = "WPS/Office 自绘编辑区";
            }
            else if (string.Equals(fw, "Qt", StringComparison.OrdinalIgnoreCase) ||
                cls.StartsWith("Qt", StringComparison.OrdinalIgnoreCase) ||
                cls.IndexOf("QWindow", StringComparison.OrdinalIgnoreCase) >= 0 ||
                cls.StartsWith("mmui::", StringComparison.OrdinalIgnoreCase))
            {
                detected = "Qt 自绘框架";
            }
            else if (string.Equals(fw, "XAML", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(cls, "ApplicationFrameWindow", StringComparison.OrdinalIgnoreCase))
            {
                detected = "UWP/WinUI (XAML)";
            }
            else if (string.Equals(fw, "WPF", StringComparison.OrdinalIgnoreCase) ||
                cls.StartsWith("HwndWrapper[", StringComparison.OrdinalIgnoreCase))
            {
                detected = "WPF";
            }
            else if (snap.Source == "ocr")
            {
                detected = "无 UIA 自绘界面（已走 OCR）";
            }

            if (detected == null) return null;
            return "检测到 " + detected + " 窗口：若某控件探测一次 L4 后台输入/Invoke 无效，该窗口及子弹窗后续动作可直接传 systemInput=true（无需每步重复试错）。";
        }

        private static Dictionary<string, object> OpAct(Dictionary<string, object> args)
        {
            object winSel;
            if (!args.TryGetValue("window", out winSel) || winSel == null)
                throw new HelperFailure("INVALID_ARGUMENT", "window 参数必填");
            var matches = Apps.ResolveWindowMatches(winSel);
            var win = matches[0];
            var geomBefore = Win32.ReadGeometry(win.Hwnd);
            bool wasPopup = Win32.IsOwnedOrPopupWindow(win.Hwnd);
            IntPtr popupOwner = wasPopup ? Win32.ResolvePopupOwnerRoot(win.Hwnd) : IntPtr.Zero;

            // Build steps list (supports both single action and batch steps[])
            var stepsList = new List<Dictionary<string, object>>();
            var rawSteps = Args.List(args, "steps");
            if (rawSteps != null && rawSteps.Count > 0)
            {
                foreach (var s in rawSteps)
                {
                    var d = s as Dictionary<string, object>;
                    if (d != null) stepsList.Add(d);
                }
            }
            else
            {
                stepsList.Add(args);
            }
            if (stepsList.Count == 0) throw new HelperFailure("INVALID_ARGUMENT", "必须提供 action 或非空 steps[]");

            bool defaultSystemInput = Args.Bool(args, "systemInput", false);
            bool defaultNormalized = Args.Bool(args, "normalized", true);

            var stepResults = new List<Dictionary<string, object>>();
            int[] lastClientPoint = null;
            int[] lastScreenPoint = null;

            for (int idx = 0; idx < stepsList.Count; idx++)
            {
                var step = stepsList[idx];
                string act = Args.Str(step, "action", "").Trim().ToLowerInvariant();
                if (string.IsNullOrEmpty(act))
                    throw new HelperFailure("INVALID_ARGUMENT", "步骤 #" + (idx + 1) + " 缺少 action");

                bool sysIn = step.ContainsKey("systemInput") ? Args.Bool(step, "systemInput", false) : defaultSystemInput;
                bool norm = step.ContainsKey("normalized") ? Args.Bool(step, "normalized", true) : defaultNormalized;
                var curGeom = Win32.ReadGeometry(win.Hwnd);

                if (sysIn)
                {
                    IntPtr fgBefore = Win32.GetForegroundWindow();
                    if (_borrowedFromHwnd == IntPtr.Zero && fgBefore != IntPtr.Zero && !Win32.SameApp(fgBefore, win.Hwnd))
                        _borrowedFromHwnd = fgBefore;
                    _lastL1TargetHwnd = wasPopup && popupOwner != IntPtr.Zero ? popupOwner : win.Hwnd;
                }

                Dictionary<string, object> stepRes = ExecuteSingleAction(win, curGeom, step, act, sysIn, norm);
                stepRes["stepIndex"] = idx;
                stepRes["action"] = act;
                stepResults.Add(stepRes);

                if (stepRes.ContainsKey("client") && stepRes["client"] is int[])
                    lastClientPoint = (int[])stepRes["client"];
                if (stepRes.ContainsKey("screen") && stepRes["screen"] is int[])
                    lastScreenPoint = (int[])stepRes["screen"];
            }

            _activity.WatchWindow(win.Hwnd, win.Title);
            IntPtr fgNow = Win32.GetForegroundWindow();
            bool isForeground = fgNow == win.Hwnd || Win32.SameApp(fgNow, win.Hwnd);

            var outData = new Dictionary<string, object>
            {
                { "ok", true },
                { "hwnd", win.Hwnd.ToInt64() },
                { "title", Win32.SafeWindowTitle(win.Hwnd) },
                { "appId", win.AppId },
                { "appName", win.AppName },
                { "foreground", isForeground },
                { "borrowedFocus", _borrowedFromHwnd != IntPtr.Zero },
                { "bounds", Win32.ReadGeometry(win.Hwnd).ToBoundsDict() },
                { "clientBounds", Win32.ReadGeometry(win.Hwnd).ToClientBoundsDict() },
                { "lastClientPoint", lastClientPoint },
                { "lastScreenPoint", lastScreenPoint },
                { "steps", stepResults },
                { "heldInputs", _input.Held.Snapshot() },
                { "activity", _activity.TakeWindowActivity() }
            };
            AttachMatches(outData, matches);

            string obsAfter = Args.Str(args, "observeAfter", "none").Trim().ToLowerInvariant();
            if (obsAfter != "none" && !string.IsNullOrEmpty(obsAfter))
            {
                Thread.Sleep(90);
                IntPtr obsHwnd = win.Hwnd;
                if ((!Win32.IsWindow(obsHwnd) || !Win32.IsWindowVisible(obsHwnd)) && wasPopup && popupOwner != IntPtr.Zero && Win32.IsWindow(popupOwner))
                {
                    obsHwnd = popupOwner;
                    outData["popupClosedFallbackToOwner"] = true;
                }
                var obsArgs = new Dictionary<string, object>
                {
                    { "window", obsHwnd.ToInt64() },
                    { "tree", obsAfter == "tree" || obsAfter == "diff" || obsAfter == "both" },
                    { "showDiff", obsAfter == "diff" },
                    { "screenshot", obsAfter == "screenshot" || obsAfter == "both" },
                    { "ocr", "auto" }
                };
                try { outData["afterObserve"] = OpObserve(obsArgs); }
                catch (Exception ex) { outData["afterObserveError"] = ex.Message; }
            }
            return outData;
        }

        private static Dictionary<string, object> ExecuteSingleAction(
            WindowEntry win,
            WindowGeometry curGeom,
            Dictionary<string, object> step,
            string act,
            bool systemInput,
            bool normalized)
        {
            if (act == "sleep")
            {
                int ms = Math.Max(10, Math.Min(10000, Args.Int(step, "ms", 200)));
                Thread.Sleep(ms);
                return new Dictionary<string, object> { { "ok", true }, { "sleptMs", ms }, { "disruptionLevel", 4 } };
            }

            // UIA Pattern actions (Level 4, zero focus steal!)
            if (act == "invoke" || act == "toggle" || act == "select" || act == "expand" || act == "collapse" || act == "scroll_item" || act == "set_value" || act == "select_text" || act == "pattern")
            {
                string refStr = Args.Str(step, "ref");
                if (string.IsNullOrEmpty(refStr))
                    throw new HelperFailure("INVALID_ARGUMENT", act + " 需要提供控件引用 ref（如 @c3）");
                var entry = _ax.LookupRef(win.Hwnd, refStr);
                string patName = act == "pattern" ? Args.Str(step, "pattern") : act;
                object patArg = step.ContainsKey("argument") ? step["argument"] : (step.ContainsKey("text") ? step["text"] : (step.ContainsKey("value") ? step["value"] : null));
                return _ax.ExecutePatternAction(win.Hwnd, entry, patName, patArg);
            }

            // Click / double_click / right_click
            if (act == "click" || act == "double_click" || act == "right_click")
            {
                string btn = act == "right_click" ? "right" : Args.Str(step, "button", "left").ToLowerInvariant();
                int count = act == "double_click" ? 2 : (btn == "double" ? 2 : Args.Int(step, "clickCount", 1));
                if (btn == "double") btn = "left";
                string[] mods = Args.StringArray(step, "modifiers");
                int holdMs = Args.Int(step, "holdMs", 0);

                // If ref is given + left single click + no modifiers + not forcing systemInput + no holdMs: try UIA default pattern first!
                string refStr = Args.Str(step, "ref");
                if (!string.IsNullOrEmpty(refStr) && btn == "left" && count == 1 && mods.Length == 0 && !systemInput && holdMs == 0)
                {
                    var entry = _ax.LookupRef(win.Hwnd, refStr);
                    if (entry.LiveElement != null)
                    {
                        try { return _ax.ExecutePatternAction(win.Hwnd, entry, "invoke", null); }
                        catch { /* smoothly fall back to coordinates below */ }
                    }
                }

                int cx, cy;
                ResolvePoint(win.Hwnd, curGeom, step, "ref", "x", "y", normalized, false, out cx, out cy);
                return _input.Click(win.Hwnd, curGeom, cx, cy, btn, count, mods, holdMs, systemInput);
            }

            if (act == "hover")
            {
                int cx, cy;
                ResolvePoint(win.Hwnd, curGeom, step, "ref", "x", "y", normalized, false, out cx, out cy);
                return _input.Hover(win.Hwnd, curGeom, cx, cy, systemInput);
            }

            if (act == "scroll")
            {
                int cx, cy;
                ResolvePoint(win.Hwnd, curGeom, step, "ref", "x", "y", normalized, true, out cx, out cy);
                return _input.Scroll(win.Hwnd, curGeom, cx, cy, Args.Str(step, "direction", "down"), Args.Int(step, "amount", 3), systemInput);
            }

            if (act == "drag")
            {
                int fx, fy, tx, ty;
                ResolvePoint(win.Hwnd, curGeom, step, "ref", "x", "y", normalized, false, out fx, out fy);
                ResolvePoint(win.Hwnd, curGeom, step, "toRef", "toX", "toY", normalized, false, out tx, out ty);
                return _input.Drag(win.Hwnd, curGeom, fx, fy, tx, ty, Args.Str(step, "button", "left"), Args.Int(step, "durationMs", 200), systemInput);
            }

            if (act == "type")
            {
                string text = Args.Str(step, "text", "");
                string refStr = Args.Str(step, "ref");
                bool hasXY = Args.NullableDouble(step, "x").HasValue && Args.NullableDouble(step, "y").HasValue;
                bool clear = Args.Bool(step, "clear", false);
                string pressAfter = Args.Str(step, "pressAfter");

                // Background fast-path: if ref is UIA Edit supporting ValuePattern and not forcing systemInput
                // (also supports pressAfter by sending background Press immediately after ValuePattern.SetValue)
                if (!string.IsNullOrEmpty(refStr) && !systemInput)
                {
                    var entry = _ax.LookupRef(win.Hwnd, refStr);
                    if (entry.LiveElement != null && entry.Patterns != null && entry.Patterns.Contains("Value"))
                    {
                        try
                        {
                            var patRes = _ax.ExecutePatternAction(win.Hwnd, entry, "set_value", text);
                            if (!string.IsNullOrWhiteSpace(pressAfter))
                            {
                                Thread.Sleep(30);
                                _input.Press(win.Hwnd, pressAfter.Trim(), null, false);
                                patRes["pressedAfter"] = pressAfter.Trim();
                            }
                            return patRes;
                        }
                        catch { /* fall back to click + keyboard input */ }
                    }
                }

                // Focus target first if ref or x/y provided (stays strictly background when systemInput=false!)
                IntPtr preferredRecipient = IntPtr.Zero;
                if (!string.IsNullOrEmpty(refStr) || hasXY)
                {
                    int cx, cy;
                    ResolvePoint(win.Hwnd, curGeom, step, "ref", "x", "y", normalized, false, out cx, out cy);
                    preferredRecipient = _input.ResolveRecipientAt(win.Hwnd, curGeom, cx, cy);
                    _input.Click(win.Hwnd, curGeom, cx, cy, "left", 1, null, 0, systemInput);
                    Thread.Sleep(25);
                }
                return _input.TypeText(win.Hwnd, text, Args.Str(step, "method", "auto"), clear, pressAfter, systemInput, preferredRecipient);
            }

            if (act == "press")
            {
                string key = Args.Str(step, "key", "");
                string[] mods = Args.StringArray(step, "modifiers");
                return _input.Press(win.Hwnd, key, mods, systemInput);
            }

            if (act == "key_event")
            {
                return _input.KeyEvent(win.Hwnd, Args.Str(step, "key", ""), Args.Str(step, "direction", ""), systemInput);
            }

            if (act == "mouse_toggle")
            {
                return _input.MouseToggle(win.Hwnd, Args.Str(step, "button", "left"), Args.Str(step, "direction", ""));
            }

            throw new HelperFailure("INVALID_ARGUMENT", "不支持的动作: " + act);
        }

        private static void ResolvePoint(
            IntPtr hwnd,
            WindowGeometry curGeom,
            Dictionary<string, object> step,
            string refKey,
            string xKey,
            string yKey,
            bool normalized,
            bool fallbackCenter,
            out int clientX,
            out int clientY)
        {
            string refStr = Args.Str(step, refKey);
            if (!string.IsNullOrEmpty(refStr))
            {
                var entry = _ax.LookupRef(hwnd, refStr);
                // Refresh live UIA element bounding rectangle so slight layout shifts never miss
                if (entry.LiveElement != null)
                {
                    try
                    {
                        var r = entry.LiveElement.Current.BoundingRectangle;
                        if (!r.IsEmpty && r.Width > 0 && r.Height > 0)
                        {
                            clientX = (int)Math.Round(r.Left + r.Width / 2.0) - curGeom.ClientLeft;
                            clientY = (int)Math.Round(r.Top + r.Height / 2.0) - curGeom.ClientTop;
                            return;
                        }
                    }
                    catch { }
                }
                clientX = entry.ClientCenter[0];
                clientY = entry.ClientCenter[1];
                return;
            }

            double? xVal = Args.NullableDouble(step, xKey);
            double? yVal = Args.NullableDouble(step, yKey);
            if (xVal.HasValue && yVal.HasValue)
            {
                var snap = _ax.GetSnapshot(hwnd);
                if (snap != null && !curGeom.SameClientShape(snap.Geometry))
                {
                    throw new HelperFailure(
                        "WINDOW_CHANGED",
                        string.Format("窗口自上次观察后尺寸或 DPI 发生变化（{0}x{1} -> {2}x{3}），已拒绝使用旧坐标——请重新 computer_observe。",
                            snap.Geometry.ClientWidth, snap.Geometry.ClientHeight, curGeom.ClientWidth, curGeom.ClientHeight));
                }
                if (normalized)
                {
                    if (xVal.Value < -1.0 || xVal.Value > 1000.0 || yVal.Value < -1.0 || yVal.Value > 1000.0)
                    {
                        throw new HelperFailure(
                            "INVALID_ARGUMENT",
                            string.Format("坐标 ({0}, {1}) 超出 0..999 归一化范围：默认 normalized=true 使用 0..999 窗口千分比；如要传截图像素请显式传 normalized=false，或直接传控件 ref=\"@cN\"。",
                                Math.Round(xVal.Value, 1), Math.Round(yVal.Value, 1)));
                    }
                    double nx = Math.Max(0.0, Math.Min(999.0, xVal.Value));
                    double ny = Math.Max(0.0, Math.Min(999.0, yVal.Value));
                    int ox = snap != null && snap.IsRegionCrop ? snap.OffsetX : 0;
                    int oy = snap != null && snap.IsRegionCrop ? snap.OffsetY : 0;
                    int rw = snap != null && snap.IsRegionCrop && snap.RegionW > 0 ? snap.RegionW : curGeom.ClientWidth;
                    int rh = snap != null && snap.IsRegionCrop && snap.RegionH > 0 ? snap.RegionH : curGeom.ClientHeight;
                    clientX = ox + (int)Math.Round(nx * rw / 1000.0);
                    clientY = oy + (int)Math.Round(ny * rh / 1000.0);
                    return;
                }
                // Screenshot pixel coordinates
                int offX = snap != null ? snap.OffsetX : 0;
                int offY = snap != null ? snap.OffsetY : 0;
                double sx = snap != null && snap.ScaleX > 0 ? snap.ScaleX : 1.0;
                double sy = snap != null && snap.ScaleY > 0 ? snap.ScaleY : 1.0;
                clientX = offX + (int)Math.Round(xVal.Value / sx);
                clientY = offY + (int)Math.Round(yVal.Value / sy);
                return;
            }

            if (fallbackCenter)
            {
                clientX = curGeom.ClientWidth / 2;
                clientY = curGeom.ClientHeight / 2;
                return;
            }

            throw new HelperFailure("INVALID_ARGUMENT", "请提供控件引用 " + refKey + "（如 @c3）或坐标 (" + xKey + ", " + yKey + ")");
        }

        private static Dictionary<string, object> OpWait(Dictionary<string, object> args)
        {
            string condition = Args.Str(args, "condition", "appear").Trim().ToLowerInvariant();
            bool wantAppear = condition != "disappear";
            int timeoutMs = Math.Max(200, Math.Min(30000, Args.Int(args, "timeoutMs", 5000)));
            int intervalMs = Math.Max(100, Math.Min(1000, Args.Int(args, "intervalMs", 200)));
            object winSel = args.ContainsKey("window") ? args["window"] : null;
            string query = Args.Str(args, "query");

            var sw = Stopwatch.StartNew();
            while (true)
            {
                bool matched = false;
                Dictionary<string, object> detail = null;
                if (winSel != null && string.IsNullOrWhiteSpace(query))
                {
                    try
                    {
                        var ms = Apps.ResolveWindowMatches(winSel, 4);
                        matched = ms.Count > 0;
                        if (matched) detail = ms[0].ToDict();
                    }
                    catch { matched = false; }
                }
                else if (winSel != null && !string.IsNullOrWhiteSpace(query))
                {
                    try
                    {
                        var ms = Apps.ResolveWindowMatches(winSel, 1);
                        var w = ms[0];
                        var geom = Win32.ReadGeometry(w.Hwnd);
                        var snap = _ax.ObserveUiaWithTimeout(w.Hwnd, geom, query, 20, 12, false, false, true, false, 1800, 3500);
                        if (snap.Items.Count > 0)
                        {
                            _ax.StoreSnapshot(snap);
                            matched = true;
                            detail = new Dictionary<string, object>
                            {
                                { "hwnd", w.Hwnd.ToInt64() },
                                { "title", w.Title },
                                { "source", "uia" },
                                { "tree", snap.TreeText },
                                { "itemCount", snap.Items.Count }
                            };
                        }
                        else if (Args.Bool(args, "useOcr", false))
                        {
                            var cap = CaptureAndOcr.CaptureWindowBest(w.Hwnd, geom, _activity);
                            try
                            {
                                string lang;
                                var ocrItems = CaptureAndOcr.RunWinRtOcr(cap.FullClientBitmap, query, 1, 10, out lang);
                                if (ocrItems.Count > 0)
                                {
                                    matched = true;
                                    detail = new Dictionary<string, object>
                                    {
                                        { "hwnd", w.Hwnd.ToInt64() },
                                        { "title", w.Title },
                                        { "source", "ocr" },
                                        { "itemCount", ocrItems.Count },
                                        { "matches", ocrItems.Select(x => x.ToDict()).ToList() }
                                    };
                                }
                            }
                            finally { if (cap.FullClientBitmap != null) cap.FullClientBitmap.Dispose(); }
                        }
                    }
                    catch { matched = false; }
                }
                else
                {
                    throw new HelperFailure("INVALID_ARGUMENT", "wait 需要至少提供 window 参数");
                }

                if (matched == wantAppear)
                {
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "satisfied", true },
                        { "condition", wantAppear ? "appear" : "disappear" },
                        { "elapsedMs", sw.ElapsedMilliseconds },
                        { "detail", detail }
                    };
                }

                if (sw.ElapsedMilliseconds >= timeoutMs)
                {
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "satisfied", false },
                        { "condition", wantAppear ? "appear" : "disappear" },
                        { "elapsedMs", sw.ElapsedMilliseconds },
                        { "timeoutMs", timeoutMs }
                    };
                }
                Thread.Sleep(intervalMs);
            }
        }

        private static void AttachMatches(Dictionary<string, object> payload, List<WindowEntry> matches)
        {
            if (matches == null) return;
            payload["windowMatches"] = matches.Count;
            payload["windowCandidates"] = matches.Take(4).Select(m => new Dictionary<string, object>
            {
                { "hwnd", m.Hwnd.ToInt64() },
                { "title", m.Title },
                { "appName", m.AppName }
            }).ToList();
        }
    }
}
