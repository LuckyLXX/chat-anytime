using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace PiDesktop.Helper
{
    internal sealed class WindowEntry
    {
        public IntPtr Hwnd;
        public string Title;
        public string ClassName;
        public uint Pid;
        public string ExePath;
        public string AppId;
        public string AppName;
        public WindowGeometry Geometry;
        public bool Minimized;
        public bool Maximized;
        public bool Foreground;

        public Dictionary<string, object> ToDict()
        {
            return new Dictionary<string, object>
            {
                { "hwnd", Hwnd.ToInt64() },
                { "title", Title },
                { "class", ClassName },
                { "pid", (long)Pid },
                { "exePath", ExePath },
                { "appId", AppId },
                { "appName", AppName },
                { "bounds", Geometry.ToBoundsDict() },
                { "clientBounds", Geometry.ToClientBoundsDict() },
                { "client_w", Geometry.ClientWidth },
                { "client_h", Geometry.ClientHeight },
                { "w", Geometry.WindowWidth },
                { "h", Geometry.WindowHeight },
                { "dpi", (long)Geometry.Dpi },
                { "minimized", Minimized },
                { "maximized", Maximized },
                { "foreground", Foreground }
            };
        }
    }

    internal static class Apps
    {
        private static readonly string[] IgnoredClasses = new[]
        {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
            "Windows.UI.Core.CoreWindow", "EdgeUiInputTopWndClass", "NativeHWNDHost"
        };

        public static List<WindowEntry> EnumerateWindows(bool includeMinimized = true)
        {
            IntPtr fg = Win32.GetForegroundWindow();
            var list = new List<WindowEntry>();
            var exeCache = new Dictionary<uint, string>();
            var aumidCache = new Dictionary<uint, string>();
            var nameCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            Win32.EnumWindows((hwnd, _) =>
            {
                if (!Win32.IsWindowVisible(hwnd)) return true;
                if (Win32.IsCloaked(hwnd)) return true;
                bool minimized = Win32.IsIconic(hwnd);
                if (!includeMinimized && minimized) return true;

                long exStyle = Win32.GetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE).ToInt64();
                if ((exStyle & Win32.WS_EX_TOOLWINDOW) != 0) return true;

                string title = Win32.SafeWindowTitle(hwnd);
                if (string.IsNullOrWhiteSpace(title)) return true;

                string cls = Win32.SafeClassName(hwnd);
                if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd")
                    return true;

                var geom = Win32.ReadGeometry(hwnd);
                if (!minimized && (geom.WindowWidth < 40 || geom.WindowHeight < 20)) return true;

                uint pid = Win32.WindowPid(hwnd);
                string exe;
                if (!exeCache.TryGetValue(pid, out exe))
                {
                    exe = Win32.ProcessExePath(pid);
                    exeCache[pid] = exe;
                }
                string aumid;
                if (!aumidCache.TryGetValue(pid, out aumid))
                {
                    aumid = Win32.ProcessAumid(pid);
                    aumidCache[pid] = aumid;
                }

                string appId = !string.IsNullOrEmpty(aumid)
                    ? aumid
                    : (!string.IsNullOrEmpty(exe) ? exe : ("pid:" + pid));

                string appName;
                if (!string.IsNullOrEmpty(exe))
                {
                    if (!nameCache.TryGetValue(exe, out appName))
                    {
                        appName = Win32.ExeDisplayName(exe);
                        nameCache[exe] = appName;
                    }
                }
                else
                {
                    appName = title;
                }

                list.Add(new WindowEntry
                {
                    Hwnd = hwnd,
                    Title = title,
                    ClassName = cls,
                    Pid = pid,
                    ExePath = exe,
                    AppId = appId,
                    AppName = string.IsNullOrEmpty(appName) ? title : appName,
                    Geometry = geom,
                    Minimized = minimized,
                    Maximized = Win32.IsZoomed(hwnd),
                    Foreground = hwnd == fg
                });
                return true;
            }, IntPtr.Zero);

            return list;
        }

        public static List<WindowEntry> ResolveWindowMatches(object selectorObj, int limit = 8)
        {
            if (selectorObj == null) throw new HelperFailure("INVALID_ARGUMENT", "window selector is required");
            string raw = Convert.ToString(selectorObj).Trim();
            if (string.IsNullOrEmpty(raw)) throw new HelperFailure("INVALID_ARGUMENT", "window selector is empty");

            long parsedHwnd;
            if (long.TryParse(raw, out parsedHwnd) && parsedHwnd > 0)
            {
                IntPtr h = new IntPtr(parsedHwnd);
                if (!Win32.IsWindow(h))
                    throw new HelperFailure("WINDOW_NOT_FOUND", "invalid hwnd: " + parsedHwnd);
                var all = EnumerateWindows(true);
                var found = all.FirstOrDefault(w => w.Hwnd == h);
                if (found != null) return new List<WindowEntry> { found };
                uint pid = Win32.WindowPid(h);
                string exe = Win32.ProcessExePath(pid);
                string aumid = Win32.ProcessAumid(pid);
                string title = Win32.SafeWindowTitle(h);
                return new List<WindowEntry>
                {
                    new WindowEntry
                    {
                        Hwnd = h,
                        Title = title,
                        ClassName = Win32.SafeClassName(h),
                        Pid = pid,
                        ExePath = exe,
                        AppId = !string.IsNullOrEmpty(aumid) ? aumid : (!string.IsNullOrEmpty(exe) ? exe : ("pid:" + pid)),
                        AppName = !string.IsNullOrEmpty(exe) ? Win32.ExeDisplayName(exe) : title,
                        Geometry = Win32.ReadGeometry(h),
                        Minimized = Win32.IsIconic(h),
                        Maximized = Win32.IsZoomed(h),
                        Foreground = h == Win32.GetForegroundWindow()
                    }
                };
            }

            var windows = EnumerateWindows(true);
            string needle = raw.ToLowerInvariant();
            var exact = new List<WindowEntry>();
            var partial = new List<WindowEntry>();
            foreach (var w in windows)
            {
                if (string.Equals(w.Title, raw, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(w.AppId, raw, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(w.AppName, raw, StringComparison.OrdinalIgnoreCase))
                {
                    exact.Add(w);
                }
                else if ((w.Title != null && w.Title.ToLowerInvariant().Contains(needle)) ||
                         (w.AppName != null && w.AppName.ToLowerInvariant().Contains(needle)) ||
                         (w.ExePath != null && Path.GetFileNameWithoutExtension(w.ExePath).ToLowerInvariant().Contains(needle)))
                {
                    partial.Add(w);
                }
            }
            var combined = exact.Concat(partial).Take(limit).ToList();
            if (combined.Count == 0)
                throw new HelperFailure("WINDOW_NOT_FOUND", "window not found: " + raw);
            return combined;
        }

        public static Dictionary<string, object> ListRunningApps(string query)
        {
            var windows = EnumerateWindows(true);
            string q = string.IsNullOrWhiteSpace(query) ? null : query.Trim().ToLowerInvariant();
            var groups = new Dictionary<string, List<WindowEntry>>(StringComparer.OrdinalIgnoreCase);
            var order = new List<string>();
            foreach (var w in windows)
            {
                if (q != null)
                {
                    bool hit = (w.Title != null && w.Title.ToLowerInvariant().Contains(q)) ||
                               (w.AppName != null && w.AppName.ToLowerInvariant().Contains(q)) ||
                               (w.AppId != null && w.AppId.ToLowerInvariant().Contains(q)) ||
                               (w.ClassName != null && w.ClassName.ToLowerInvariant().Contains(q));
                    if (!hit) continue;
                }
                List<WindowEntry> bucket;
                if (!groups.TryGetValue(w.AppId, out bucket))
                {
                    bucket = new List<WindowEntry>();
                    groups[w.AppId] = bucket;
                    order.Add(w.AppId);
                }
                bucket.Add(w);
            }

            var apps = new List<Dictionary<string, object>>();
            foreach (var appId in order)
            {
                var wins = groups[appId];
                var first = wins[0];
                apps.Add(new Dictionary<string, object>
                {
                    { "appId", first.AppId },
                    { "appName", first.AppName },
                    { "exePath", first.ExePath },
                    { "isRunning", true },
                    { "foreground", wins.Any(x => x.Foreground) },
                    { "windows", wins.Select(x => x.ToDict()).ToList() }
                });
            }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "apps", apps },
                { "windows", windows.Where(w => q == null || (w.Title ?? "").ToLowerInvariant().Contains(q) || (w.AppName ?? "").ToLowerInvariant().Contains(q)).Take(60).Select(x => x.ToDict()).ToList() },
                { "totalWindows", windows.Count }
            };
        }

        /// <summary>
        /// Enumerates installed Windows apps via Shell.Application NameSpace("shell:AppsFolder") (StartApps),
        /// enriched with running window status. Also accepts direct existing .exe paths.
        /// </summary>
        public static Dictionary<string, object> FindInstalledApps(string query, int limit = 30)
        {
            string trimmed = (query ?? "").Trim();
            var running = EnumerateWindows(true);
            var runningById = new HashSet<string>(running.Select(w => w.AppId), StringComparer.OrdinalIgnoreCase);
            var runningByName = new HashSet<string>(running.Select(w => w.AppName), StringComparer.OrdinalIgnoreCase);

            var matches = new List<Dictionary<string, object>>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            // Direct .exe path
            if (!string.IsNullOrEmpty(trimmed) && Path.IsPathRooted(trimmed) && File.Exists(trimmed))
            {
                string full = Path.GetFullPath(trimmed);
                matches.Add(new Dictionary<string, object>
                {
                    { "appId", full },
                    { "appName", Win32.ExeDisplayName(full) },
                    { "exePath", full },
                    { "isRunning", runningById.Contains(full) },
                    { "source", "exe" }
                });
                return new Dictionary<string, object> { { "ok", true }, { "apps", matches }, { "total", 1 } };
            }

            string needle = trimmed.ToLowerInvariant();

            // 1) Running apps first
            foreach (var w in running)
            {
                if (!seen.Add(w.AppId)) continue;
                if (needle.Length == 0 ||
                    (w.AppName ?? "").ToLowerInvariant().Contains(needle) ||
                    (w.Title ?? "").ToLowerInvariant().Contains(needle) ||
                    (w.AppId ?? "").ToLowerInvariant().Contains(needle))
                {
                    matches.Add(new Dictionary<string, object>
                    {
                        { "appId", w.AppId },
                        { "appName", w.AppName },
                        { "exePath", w.ExePath },
                        { "isRunning", true },
                        { "source", "running" }
                    });
                }
            }

            // 2) Installed StartApps via COM Shell.Application (runs on STA thread via helper or inline)
            try
            {
                var shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType != null)
                {
                    dynamic shell = Activator.CreateInstance(shellType);
                    dynamic folder = shell.NameSpace("shell:AppsFolder");
                    if (folder != null)
                    {
                        dynamic items = folder.Items();
                        foreach (dynamic item in items)
                        {
                            string name = "";
                            string path = "";
                            try { name = Convert.ToString(item.Name) ?? ""; } catch { }
                            try { path = Convert.ToString(item.Path) ?? ""; } catch { }
                            if (string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(path)) continue;
                            if (!seen.Add(path)) continue;
                            if (needle.Length == 0 ||
                                name.ToLowerInvariant().Contains(needle) ||
                                path.ToLowerInvariant().Contains(needle))
                            {
                                matches.Add(new Dictionary<string, object>
                                {
                                    { "appId", path },
                                    { "appName", name },
                                    { "exePath", path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && File.Exists(path) ? path : "" },
                                    { "isRunning", runningById.Contains(path) || runningByName.Contains(name) },
                                    { "source", "start_apps" }
                                });
                            }
                            if (matches.Count >= Math.Max(limit, 80)) break;
                        }
                    }
                    try { Marshal.FinalReleaseComObject(shell); } catch { }
                }
            }
            catch { }

            var trimmedList = matches.Take(Math.Max(1, Math.Min(100, limit))).ToList();
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "apps", trimmedList },
                { "total", matches.Count }
            };
        }

        private static string FindExecutableOnPath(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            string name = raw.Trim().Trim('"');
            if (name.Contains("\\") || name.Contains("/"))
            {
                try { return File.Exists(name) ? Path.GetFullPath(name) : null; }
                catch { return null; }
            }
            var candidates = new List<string> { name };
            if (!name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                candidates.Add(name + ".exe");
            }
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            var dirs = new List<string>();
            string sys32 = Environment.GetFolderPath(Environment.SpecialFolder.System);
            if (!string.IsNullOrEmpty(sys32)) dirs.Add(sys32);
            foreach (var part in pathEnv.Split(';'))
            {
                string d = (part ?? "").Trim();
                if (!string.IsNullOrEmpty(d)) dirs.Add(d);
            }
            foreach (var dir in dirs)
            {
                foreach (var file in candidates)
                {
                    try
                    {
                        string full = Path.Combine(dir, file);
                        if (File.Exists(full)) return Path.GetFullPath(full);
                    }
                    catch { }
                }
            }
            return null;
        }

        /// <summary>
        /// Resolves a window selector OR launch target into canonical application identity + optional icon PNG data URL.
        /// Used by PiDesktop's per-app consent gate before observation or input.
        /// </summary>
        public static Dictionary<string, object> ResolveAppTarget(Dictionary<string, object> args)
        {
            bool includeIcon = Args.Bool(args, "includeIcon", true);
            object winSel;
            if (args.TryGetValue("window", out winSel) && winSel != null && !string.IsNullOrWhiteSpace(Convert.ToString(winSel)))
            {
                try
                {
                    var matches = ResolveWindowMatches(winSel, 1);
                    if (matches.Count > 0)
                    {
                        var win = matches[0];
                        bool persistable = !string.IsNullOrEmpty(win.AppId)
                            && !win.AppId.StartsWith("pid:", StringComparison.OrdinalIgnoreCase);
                        string icon = includeIcon ? AppIcons.ExtractIconDataUrl(win.ExePath, win.AppId) : null;
                        var res = new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "found", true },
                            { "hwnd", win.Hwnd.ToInt64() },
                            { "appId", win.AppId },
                            { "appName", win.AppName },
                            { "exePath", win.ExePath ?? "" },
                            { "windowTitle", win.Title ?? "" },
                            { "persistable", persistable }
                        };
                        if (!string.IsNullOrEmpty(icon)) res["iconDataUrl"] = icon;
                        return res;
                    }
                }
                catch (HelperFailure)
                {
                    return new Dictionary<string, object> { { "ok", true }, { "found", false } };
                }
            }

            string appQuery = Args.Str(args, "app") ?? Args.Str(args, "appId") ?? Args.Str(args, "query");
            if (!string.IsNullOrWhiteSpace(appQuery))
            {
                string trimmed = appQuery.Trim();
                string appId = null;
                string appName = null;
                string exePath = "";

                if (File.Exists(trimmed))
                {
                    string full = Path.GetFullPath(trimmed);
                    appId = full;
                    exePath = full;
                    appName = Win32.ExeDisplayName(full);
                }
                else
                {
                    var found = FindInstalledApps(trimmed, 10);
                    var list = found["apps"] as List<Dictionary<string, object>>;
                    if (list != null && list.Count > 0)
                    {
                        var exact = list.FirstOrDefault(a =>
                            string.Equals(Convert.ToString(a["appName"]), trimmed, StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(Convert.ToString(a["appId"]), trimmed, StringComparison.OrdinalIgnoreCase));
                        var picked = exact ?? list[0];
                        appId = Convert.ToString(picked["appId"]);
                        appName = Convert.ToString(picked["appName"]);
                        exePath = Convert.ToString(picked["exePath"]) ?? "";
                    }
                    else
                    {
                        string onPath = FindExecutableOnPath(trimmed);
                        if (!string.IsNullOrEmpty(onPath))
                        {
                            appId = onPath;
                            exePath = onPath;
                            appName = Win32.ExeDisplayName(onPath);
                        }
                        else if (trimmed.Contains("!") || trimmed.Contains("{"))
                        {
                            appId = trimmed;
                            appName = trimmed;
                        }
                    }
                }

                if (!string.IsNullOrEmpty(appId))
                {
                    string icon = includeIcon ? AppIcons.ExtractIconDataUrl(exePath, appId) : null;
                    var res = new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "found", true },
                        { "appId", appId },
                        { "appName", string.IsNullOrWhiteSpace(appName) ? appId : appName },
                        { "exePath", exePath ?? "" },
                        { "persistable", !appId.StartsWith("pid:", StringComparison.OrdinalIgnoreCase) }
                    };
                    if (!string.IsNullOrEmpty(icon)) res["iconDataUrl"] = icon;
                    return res;
                }
            }

            return new Dictionary<string, object> { { "ok", true }, { "found", false } };
        }

        /// <summary>
        /// Looks up a target in Windows shell:AppsFolder (StartApps) by exact Path (AppId), exact Name,
        /// or partial Name/Path match without an arbitrary early cutoff.
        /// Handles UWP AUMIDs (!), GUID-prefixed Win32 IDs ({...}), and custom Win32 AUMIDs
        /// such as WPS (Kingsoft.WPS.Writer), Chrome, Postman, etc.
        /// </summary>
        private static bool TryResolveStartApp(string target, bool allowPartial, out string resolvedId, out string resolvedName)
        {
            resolvedId = null;
            resolvedName = null;
            if (string.IsNullOrWhiteSpace(target)) return false;
            string trimmed = target.Trim();
            string needle = trimmed.ToLowerInvariant();
            string partialId = null;
            string partialName = null;
            try
            {
                var shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType == null) return false;
                dynamic shell = Activator.CreateInstance(shellType);
                try
                {
                    dynamic folder = shell.NameSpace("shell:AppsFolder");
                    if (folder == null) return false;
                    dynamic items = folder.Items();
                    foreach (dynamic item in items)
                    {
                        string name = "";
                        string path = "";
                        try { name = Convert.ToString(item.Name) ?? ""; } catch { }
                        try { path = Convert.ToString(item.Path) ?? ""; } catch { }
                        if (string.IsNullOrWhiteSpace(path)) continue;

                        if (string.Equals(path, trimmed, StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(name, trimmed, StringComparison.OrdinalIgnoreCase))
                        {
                            resolvedId = path;
                            resolvedName = name;
                            return true;
                        }
                        if (allowPartial && partialId == null &&
                            (name.ToLowerInvariant().Contains(needle) || path.ToLowerInvariant().Contains(needle)))
                        {
                            partialId = path;
                            partialName = name;
                        }
                    }
                }
                finally
                {
                    try { Marshal.FinalReleaseComObject(shell); } catch { }
                }
            }
            catch { }

            if (partialId != null)
            {
                resolvedId = partialId;
                resolvedName = partialName;
                return true;
            }
            return false;
        }

        public static Dictionary<string, object> LaunchApp(string appIdOrName, string arguments, int waitMs, ActivityMonitor activity)
        {
            if (string.IsNullOrWhiteSpace(appIdOrName))
                throw new HelperFailure("INVALID_ARGUMENT", "appId or executable path is required");

            // Launching an app can bring a window to the foreground -> honor activate input gap
            activity.WaitForInputGap(800, 3000, keyboardOnly: true, actionLabel: "启动应用");

            string target = appIdOrName.Trim();
            var beforeHwnds = new HashSet<long>(EnumerateWindows(true).Select(w => w.Hwnd.ToInt64()));

            // 1) Existing file path or executable on PATH / System32
            string launchTarget = target;
            bool isExeFile = File.Exists(target);
            bool isStartAppId = false;
            if (!isExeFile)
            {
                string onPath = FindExecutableOnPath(target);
                if (!string.IsNullOrEmpty(onPath))
                {
                    launchTarget = onPath;
                    isExeFile = true;
                }
            }

            // 2) Resolve via shell:AppsFolder (handles UWP AUMIDs, GUID IDs, AND Win32 custom AUMIDs like WPS/Chrome)
            if (!isExeFile)
            {
                bool allowPartial = !target.Contains("\\") && !target.Contains("/") && !target.Contains("!");
                string startId;
                string startName;
                if (TryResolveStartApp(target, allowPartial, out startId, out startName))
                {
                    launchTarget = startId;
                    if (File.Exists(startId))
                    {
                        isExeFile = true;
                    }
                    else
                    {
                        isStartAppId = true;
                    }
                }
            }

            try
            {
                if (isExeFile)
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = launchTarget,
                        Arguments = arguments ?? "",
                        UseShellExecute = true
                    };
                    Process.Start(psi);
                }
                else if (isStartAppId || launchTarget.Contains("!") || launchTarget.Contains("{"))
                {
                    string appsFolderArg = "shell:AppsFolder\\" + launchTarget;
                    if (appsFolderArg.IndexOf(' ') >= 0) appsFolderArg = "\"" + appsFolderArg + "\"";
                    var psi = new ProcessStartInfo
                    {
                        FileName = "explorer.exe",
                        Arguments = appsFolderArg,
                        UseShellExecute = true
                    };
                    Process.Start(psi);
                }
                else
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = launchTarget,
                        Arguments = arguments ?? "",
                        UseShellExecute = true
                    };
                    Process.Start(psi);
                }
            }
            catch (Exception ex)
            {
                throw new HelperFailure("LAUNCH_FAILED", "无法启动应用 " + target + ": " + ex.Message);
            }

            int wait = Math.Max(300, Math.Min(10000, waitMs <= 0 ? 2500 : waitMs));
            long deadline = Win32.GetTickCount64() + wait;
            List<WindowEntry> opened = new List<WindowEntry>();
            while (Win32.GetTickCount64() < deadline)
            {
                Thread.Sleep(150);
                var after = EnumerateWindows(true);
                opened = after.Where(w => !beforeHwnds.Contains(w.Hwnd.ToInt64())).ToList();
                if (opened.Count > 0) break;
            }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "launched", launchTarget },
                { "newWindows", opened.Select(w => w.ToDict()).ToList() }
            };
        }

        public static bool WaitRestored(IntPtr hwnd, int timeoutMs = 250)
        {
            long deadline = Win32.GetTickCount64() + timeoutMs;
            int prevW = -1, prevH = -1, stable = 0;
            while (Win32.GetTickCount64() < deadline)
            {
                if (!Win32.IsIconic(hwnd))
                {
                    var g = Win32.ReadGeometry(hwnd);
                    if (g.ClientWidth > 0 && g.ClientHeight > 0)
                    {
                        if (g.ClientWidth == prevW && g.ClientHeight == prevH)
                        {
                            stable++;
                            if (stable >= 2) return true;
                        }
                        else { prevW = g.ClientWidth; prevH = g.ClientHeight; stable = 0; }
                    }
                }
                Thread.Sleep(15);
            }
            return !Win32.IsIconic(hwnd);
        }

        /// <summary>Level 3: Show/un-minimize window in background WITHOUT stealing foreground focus.</summary>
        public static Dictionary<string, object> ShowBackground(WindowEntry win)
        {
            IntPtr fgBefore = Win32.GetForegroundWindow();
            bool wasMin = Win32.IsIconic(win.Hwnd);
            if (wasMin)
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_SHOWNOACTIVATE);
                WaitRestored(win.Hwnd, 250);
            }
            else
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_SHOWNOACTIVATE);
            }
            IntPtr fgAfter = Win32.GetForegroundWindow();
            var geom = Win32.ReadGeometry(win.Hwnd);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "action", "show" },
                { "hwnd", win.Hwnd.ToInt64() },
                { "title", Win32.SafeWindowTitle(win.Hwnd) },
                { "wasMinimized", wasMin },
                { "foregroundChanged", fgBefore != fgAfter },
                { "bounds", geom.ToBoundsDict() },
                { "clientBounds", geom.ToClientBoundsDict() }
            };
        }

        /// <summary>Level 2: Explicitly activate window to foreground (honors Input Gap).</summary>
        public static bool ActivateForeground(IntPtr hwnd, ActivityMonitor activity, bool checkGap = true)
        {
            bool minimized = Win32.IsIconic(hwnd);
            IntPtr fgNow = Win32.GetForegroundWindow();
            if (!minimized && fgNow == hwnd) return true;

            // CRITICAL: Never send synthetic Alt-up or SetForegroundWindow to an owned/popup window
            // (e.g. Qt search dropdown, emoji panel, context menu) while its same-process main window
            // is ALREADY foreground — doing so immediately dismisses transient popups!
            bool isPopup = Win32.IsOwnedOrPopupWindow(hwnd);
            if (!minimized && isPopup && Win32.SameApp(fgNow, hwnd)) return true;

            if (checkGap && activity != null)
            {
                activity.WaitForInputGap(600, 2500, keyboardOnly: true, actionLabel: "切换前台窗口");
            }
            if (minimized)
            {
                Win32.ShowWindow(hwnd, Win32.SW_RESTORE);
                WaitRestored(hwnd, 250);
            }
            if (Win32.GetForegroundWindow() != hwnd)
            {
                if (isPopup)
                {
                    IntPtr owner = Win32.ResolvePopupOwnerRoot(hwnd);
                    if (owner != IntPtr.Zero && Win32.IsWindow(owner))
                    {
                        Win32.SetForegroundWindow(owner);
                        Thread.Sleep(25);
                    }
                    else
                    {
                        Win32.SetForegroundWindow(hwnd);
                    }
                }
                else
                {
                    // Synthetic Alt-up bypasses Windows foreground lock safely for top-level main windows
                    Win32.keybd_event(0x12, 0, 2, new UIntPtr(ActivityMonitor.AgentInputTag));
                    Thread.Sleep(10);
                    if (!Win32.SetForegroundWindow(hwnd))
                    {
                        Win32.BringWindowToTop(hwnd);
                        Win32.SetFocus(hwnd);
                    }
                }
                long deadline = Win32.GetTickCount64() + 180;
                while (Win32.GetTickCount64() < deadline)
                {
                    IntPtr curFg = Win32.GetForegroundWindow();
                    if (curFg == hwnd || (isPopup && Win32.SameApp(curFg, hwnd))) break;
                    Thread.Sleep(15);
                }
            }
            IntPtr fg = Win32.GetForegroundWindow();
            return fg == hwnd || Win32.SameApp(fg, hwnd);
        }

        public static Dictionary<string, object> ControlWindow(
            WindowEntry win,
            string action,
            Dictionary<string, object> args,
            ActivityMonitor activity)
        {
            string act = (action ?? "").Trim().ToLowerInvariant();
            if (act == "show") return ShowBackground(win);
            if (act == "activate")
            {
                bool ok = ActivateForeground(win.Hwnd, activity, checkGap: !Args.Bool(args, "skipInputGap", false));
                var geom = Win32.ReadGeometry(win.Hwnd);
                return new Dictionary<string, object>
                {
                    { "ok", ok },
                    { "action", "activate" },
                    { "hwnd", win.Hwnd.ToInt64() },
                    { "title", Win32.SafeWindowTitle(win.Hwnd) },
                    { "fgTitle", Win32.SafeWindowTitle(Win32.GetForegroundWindow()) },
                    { "bounds", geom.ToBoundsDict() },
                    { "error", ok ? null : "未能将目标窗口切到前台，请检查是否被系统权限或安全窗口阻塞" }
                };
            }
            if (act == "minimize")
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_MINIMIZE);
                return new Dictionary<string, object> { { "ok", true }, { "action", "minimize" }, { "hwnd", win.Hwnd.ToInt64() }, { "title", win.Title } };
            }
            if (act == "maximize")
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_MAXIMIZE);
                Thread.Sleep(40);
                return new Dictionary<string, object> { { "ok", true }, { "action", "maximize" }, { "hwnd", win.Hwnd.ToInt64() }, { "title", win.Title }, { "bounds", Win32.ReadGeometry(win.Hwnd).ToBoundsDict() } };
            }
            if (act == "restore")
            {
                Win32.ShowWindow(win.Hwnd, Win32.SW_RESTORE);
                WaitRestored(win.Hwnd, 250);
                return new Dictionary<string, object> { { "ok", true }, { "action", "restore" }, { "hwnd", win.Hwnd.ToInt64() }, { "title", win.Title }, { "bounds", Win32.ReadGeometry(win.Hwnd).ToBoundsDict() } };
            }
            if (act == "close")
            {
                Win32.PostMessage(win.Hwnd, Win32.WM_CLOSE, UIntPtr.Zero, IntPtr.Zero);
                return new Dictionary<string, object> { { "ok", true }, { "action", "close" }, { "hwnd", win.Hwnd.ToInt64() }, { "title", win.Title } };
            }
            if (act == "move" || act == "resize")
            {
                var cur = Win32.ReadGeometry(win.Hwnd);
                int x = Args.NullableInt(args, "x") ?? cur.WindowLeft;
                int y = Args.NullableInt(args, "y") ?? cur.WindowTop;
                int w = Args.NullableInt(args, "width") ?? cur.WindowWidth;
                int h = Args.NullableInt(args, "height") ?? cur.WindowHeight;
                uint flags = Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE;
                if (act == "move") flags |= Win32.SWP_NOSIZE;
                if (act == "resize") flags |= Win32.SWP_NOMOVE;
                Win32.SetWindowPos(win.Hwnd, IntPtr.Zero, x, y, Math.Max(80, w), Math.Max(60, h), flags);
                var after = Win32.ReadGeometry(win.Hwnd);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "action", act },
                    { "hwnd", win.Hwnd.ToInt64() },
                    { "title", win.Title },
                    { "bounds", after.ToBoundsDict() }
                };
            }
            throw new HelperFailure("INVALID_ARGUMENT", "unsupported window action: " + action);
        }
    }
}
