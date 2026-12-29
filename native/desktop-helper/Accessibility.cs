using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace PiDesktop.Helper
{
    internal sealed class RefEntry
    {
        public string RefId;
        public string Source; // "uia" | "ocr"
        public string Role;
        public string Name;
        public string Value;
        public bool Enabled;
        public bool Interactive;
        public string AutoId;
        public string RuntimeId;
        public string[] Patterns;
        public int[] ClientRect; // [x1, y1, x2, y2] in client physical pixels
        public int[] ClientCenter; // [cx, cy] in client physical pixels
        public AutomationElement LiveElement;

        public Dictionary<string, object> ToDict()
        {
            return new Dictionary<string, object>
            {
                { "ref", RefId },
                { "source", Source },
                { "role", Role },
                { "name", Name },
                { "value", Value },
                { "enabled", Enabled },
                { "interactive", Interactive },
                { "auto_id", AutoId ?? "" },
                { "patterns", Patterns ?? new string[0] },
                { "rect", ClientRect },
                { "center", ClientCenter }
            };
        }
    }

    internal sealed class WindowSnapshot
    {
        public string SnapshotId;
        public IntPtr Hwnd;
        public WindowGeometry Geometry;
        public Dictionary<string, RefEntry> ByRef = new Dictionary<string, RefEntry>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, RefEntry> ByRuntimeId = new Dictionary<string, RefEntry>(StringComparer.Ordinal);
        public List<RefEntry> Items = new List<RefEntry>();
        public string TreeText = "";
        public string Source = "none";
        public string FrameworkId = "";
        public bool Truncated;
        public bool TimedOut;
        public bool HasUnreadable;
        public bool IsRegionCrop;
        public int ShotWidth;
        public int ShotHeight;
        public int OffsetX;
        public int OffsetY;
        public int RegionW;
        public int RegionH;
        public double ScaleX = 1.0;
        public double ScaleY = 1.0;
    }

    internal sealed class UiaNotice
    {
        public string Kind;
        public string RuntimeId;
    }

    internal sealed class WindowDiffWatcher : IDisposable
    {
        private readonly object _lock = new object();
        private readonly List<UiaNotice> _notices = new List<UiaNotice>();
        private readonly HashSet<string> _dedup = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<Action> _unsubs = new List<Action>();
        private readonly int _maxNotices;
        public IntPtr Hwnd { get; private set; }
        public string LastSnapshotId { get; set; }
        public bool Overflowed { get; private set; }

        public WindowDiffWatcher(IntPtr hwnd, AutomationElement root, AutomationProperty[] watchedProps, int maxNotices = 60)
        {
            Hwnd = hwnd;
            _maxNotices = maxNotices;
            var cache = new CacheRequest
            {
                TreeScope = TreeScope.Element,
                AutomationElementMode = AutomationElementMode.None
            };
            using (cache.Activate())
            {
                StructureChangedEventHandler onStruct = (sender, e) =>
                {
                    int[] rid = e.StructureChangeType == StructureChangeType.ChildRemoved
                        ? e.GetRuntimeId()
                        : TryCachedRuntimeId(sender);
                    Record(e.StructureChangeType.ToString(), FormatRuntimeId(rid));
                };
                AutomationPropertyChangedEventHandler onProp = (sender, e) =>
                {
                    Record("PropertyChanged", FormatRuntimeId(TryCachedRuntimeId(sender)));
                };
                AutomationEventHandler onText = (sender, e) =>
                {
                    Record(e.EventId == TextPattern.TextChangedEvent ? "TextChanged" : "TextSelectionChanged",
                        FormatRuntimeId(TryCachedRuntimeId(sender)));
                };
                try
                {
                    Automation.AddStructureChangedEventHandler(root, TreeScope.Subtree, onStruct);
                    _unsubs.Add(() => Automation.RemoveStructureChangedEventHandler(root, onStruct));
                    Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, onProp, watchedProps);
                    _unsubs.Add(() => Automation.RemoveAutomationPropertyChangedEventHandler(root, onProp));
                    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, root, TreeScope.Subtree, onText);
                    _unsubs.Add(() => Automation.RemoveAutomationEventHandler(TextPattern.TextChangedEvent, root, onText));
                }
                catch
                {
                    Dispose();
                    throw;
                }
            }
        }

        private void Record(string kind, string runtimeId)
        {
            lock (_lock)
            {
                string key = kind + "|" + (runtimeId ?? "");
                if (!_dedup.Add(key)) return;
                if (_notices.Count >= _maxNotices)
                {
                    Overflowed = true;
                    return;
                }
                _notices.Add(new UiaNotice { Kind = kind, RuntimeId = runtimeId });
            }
        }

        public List<UiaNotice> Drain(out bool overflowed)
        {
            lock (_lock)
            {
                overflowed = Overflowed;
                Overflowed = false;
                var copy = new List<UiaNotice>(_notices);
                _notices.Clear();
                _dedup.Clear();
                return copy;
            }
        }

        public static int[] TryCachedRuntimeId(object sender)
        {
            try
            {
                var el = sender as AutomationElement;
                if (el == null) return null;
                return el.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty, true) as int[];
            }
            catch { return null; }
        }

        public static string FormatRuntimeId(int[] parts)
        {
            if (parts == null || parts.Length == 0) return null;
            var sb = new StringBuilder();
            for (int i = 0; i < parts.Length; i++)
            {
                if (i > 0) sb.Append('/');
                sb.Append(parts[i].ToString(CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        public void Dispose()
        {
            for (int i = _unsubs.Count - 1; i >= 0; i--)
            {
                try { _unsubs[i](); } catch { }
            }
            _unsubs.Clear();
        }
    }

    internal sealed class AccessibilityEngine : IDisposable
    {
        private static readonly AutomationProperty[] CachedProperties = new AutomationProperty[]
        {
            AutomationElement.RuntimeIdProperty,
            AutomationElement.FrameworkIdProperty,
            AutomationElement.ControlTypeProperty,
            AutomationElement.NameProperty,
            AutomationElement.HelpTextProperty,
            AutomationElement.AutomationIdProperty,
            AutomationElement.IsEnabledProperty,
            AutomationElement.IsOffscreenProperty,
            AutomationElement.HasKeyboardFocusProperty,
            AutomationElement.IsPasswordProperty,
            AutomationElement.BoundingRectangleProperty,
            ValuePattern.ValueProperty,
            ValuePattern.IsReadOnlyProperty,
            RangeValuePattern.ValueProperty,
            RangeValuePattern.IsReadOnlyProperty,
            SelectionItemPattern.IsSelectedProperty,
            TogglePattern.ToggleStateProperty,
            ExpandCollapsePattern.ExpandCollapseStateProperty,
            AutomationElement.IsInvokePatternAvailableProperty,
            AutomationElement.IsTogglePatternAvailableProperty,
            AutomationElement.IsSelectionItemPatternAvailableProperty,
            AutomationElement.IsExpandCollapsePatternAvailableProperty,
            AutomationElement.IsScrollItemPatternAvailableProperty,
            AutomationElement.IsValuePatternAvailableProperty,
            AutomationElement.IsRangeValuePatternAvailableProperty,
            AutomationElement.IsScrollPatternAvailableProperty,
            AutomationElement.IsTransformPatternAvailableProperty,
            AutomationElement.IsWindowPatternAvailableProperty,
            AutomationElement.IsTextPatternAvailableProperty,
            AutomationElement.IsSelectionPatternAvailableProperty,
            AutomationElement.IsGridPatternAvailableProperty,
            AutomationElement.IsVirtualizedItemPatternAvailableProperty
        };

        private static readonly AutomationProperty[] DiffWatchedProperties = new AutomationProperty[]
        {
            AutomationElement.NameProperty,
            AutomationElement.IsEnabledProperty,
            AutomationElement.HasKeyboardFocusProperty,
            ValuePattern.ValueProperty,
            TogglePattern.ToggleStateProperty,
            SelectionItemPattern.IsSelectedProperty,
            ExpandCollapsePattern.ExpandCollapseStateProperty
        };

        private static readonly HashSet<string> InteractiveRoles = new HashSet<string>(StringComparer.Ordinal)
        {
            "Button", "CheckBox", "ComboBox", "DataItem", "Document", "Edit",
            "Hyperlink", "ListItem", "MenuItem", "RadioButton", "ScrollBar",
            "Slider", "Spinner", "SplitButton", "TabItem", "TreeItem"
        };

        private static readonly HashSet<string> ContainerRoles = new HashSet<string>(StringComparer.Ordinal)
        {
            "Pane", "Group", "Custom", "Window", "ToolBar", "MenuBar",
            "List", "Tree", "Tab", "Table", "Header", "Other"
        };

        private static readonly HashSet<string> LargeCollectionRoles = new HashSet<string>(StringComparer.Ordinal)
        {
            "List", "Tree", "Table", "DataGrid"
        };

        private sealed class TreeRowNode
        {
            public string Text;
            public List<TreeRowNode> Children = new List<TreeRowNode>();
        }

        private sealed class WalkItem
        {
            public AutomationElement Element;
            public int Depth;
            public TreeRowNode ParentRow;
        }

        private readonly object _stateLock = new object();
        private readonly Dictionary<long, WindowSnapshot> _snapshots = new Dictionary<long, WindowSnapshot>();
        private readonly LinkedList<long> _lru = new LinkedList<long>();
        private const int MaxCachedWindows = 16;
        private const int DefaultCollectionChildCap = 25;
        private WindowDiffWatcher _watcher;

        public WindowSnapshot GetSnapshot(IntPtr hwnd)
        {
            lock (_stateLock)
            {
                WindowSnapshot snap;
                return _snapshots.TryGetValue(hwnd.ToInt64(), out snap) ? snap : null;
            }
        }

        public void StoreSnapshot(WindowSnapshot snap)
        {
            lock (_stateLock)
            {
                long key = snap.Hwnd.ToInt64();
                _snapshots[key] = snap;
                _lru.Remove(key);
                _lru.AddLast(key);
                while (_lru.Count > MaxCachedWindows)
                {
                    long oldest = _lru.First.Value;
                    _lru.RemoveFirst();
                    _snapshots.Remove(oldest);
                }
            }
        }

        public WindowSnapshot ObserveUiaWithTimeout(
            IntPtr hwnd,
            WindowGeometry geom,
            string query,
            int maxNodes,
            int maxDepth,
            bool interactiveOnly,
            bool includeMenus,
            bool includeBounds,
            bool showDiff,
            int timeBudgetMs = 3500,
            int hardTimeoutMs = 6000)
        {
            int softBudget = Math.Max(400, Math.Min(15000, timeBudgetMs));
            int hardLimit = Math.Max(softBudget + 1500, Math.Min(20000, hardTimeoutMs));
            WindowSnapshot result = null;
            Exception caught = null;
            int cancelled = 0;
            var done = new ManualResetEventSlim(false);

            var worker = new Thread((ThreadStart)delegate
            {
                try
                {
                    result = ObserveUia(
                        hwnd, geom, query, maxNodes, maxDepth,
                        interactiveOnly, includeMenus, includeBounds, showDiff,
                        softBudget, delegate { return Thread.VolatileRead(ref cancelled) != 0; });
                }
                catch (Exception ex)
                {
                    caught = ex;
                }
                finally
                {
                    try { done.Set(); } catch { }
                }
            });
            worker.IsBackground = true;
            try { worker.SetApartmentState(ApartmentState.MTA); } catch { }
            worker.Start();

            if (!done.Wait(hardLimit))
            {
                Thread.VolatileWrite(ref cancelled, 1);
                throw new TimeoutException("UIA 树读取超过 " + Math.Round(hardLimit / 1000.0, 1).ToString(CultureInfo.InvariantCulture) + "s，已跳过 UIA 自动降级为 OCR/截图（既有快照已保留）");
            }
            if (caught != null) throw caught;
            return result;
        }

        public RefEntry LookupRef(IntPtr hwnd, string rawRef)
        {
            string normalized = NormalizeRef(rawRef);
            var snap = GetSnapshot(hwnd);
            RefEntry entry;
            if (snap == null || !snap.ByRef.TryGetValue(normalized, out entry))
            {
                throw new HelperFailure(
                    "STALE_SNAPSHOT",
                    "未找到控件引用 " + rawRef + "（窗口 hwnd=" + hwnd.ToInt64() + " 无快照或引用已过期）：请先调用 computer_observe 获取最新 @cN 引用。");
            }
            return entry;
        }

        public static string NormalizeRef(string raw)
        {
            string s = (raw ?? "").Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(s)) return "";
            if (s.StartsWith("@c")) return s;
            if (s.StartsWith("c") && s.Length > 1 && IsDigits(s.Substring(1))) return "@" + s;
            if (IsDigits(s)) return "@c" + s;
            return s;
        }

        private static bool IsDigits(string s)
        {
            for (int i = 0; i < s.Length; i++)
                if (s[i] < '0' || s[i] > '9') return false;
            return s.Length > 0;
        }

        public WindowSnapshot ObserveUia(
            IntPtr hwnd,
            WindowGeometry geom,
            string query,
            int maxNodes,
            int maxDepth,
            bool interactiveOnly,
            bool includeMenus,
            bool includeBounds,
            bool showDiff,
            int timeBudgetMs = 3500,
            Func<bool> isCancelled = null)
        {
            var sw = Stopwatch.StartNew();
            var previous = GetSnapshot(hwnd);
            var snap = new WindowSnapshot
            {
                SnapshotId = Guid.NewGuid().ToString("N"),
                Hwnd = hwnd,
                Geometry = geom,
                Source = "uia",
                RegionW = geom.ClientWidth,
                RegionH = geom.ClientHeight
            };

            var cache = new CacheRequest
            {
                AutomationElementMode = AutomationElementMode.Full,
                TreeScope = TreeScope.Element
            };
            foreach (var prop in CachedProperties) cache.Add(prop);

            AutomationElement root;
            try
            {
                var rawRoot = AutomationElement.FromHandle(hwnd);
                if (rawRoot == null) throw new HelperFailure("STALE_SNAPSHOT", "无法构建窗口 UIA 根元素");
                root = rawRoot.GetUpdatedCache(cache);
            }
            catch (ElementNotAvailableException)
            {
                throw new HelperFailure("STALE_SNAPSHOT", "目标窗口 UIA 根元素不可用，请重新枚举窗口");
            }

            // Drain existing UIA diff watcher if matching; defer installing a new watcher until walk completes within budget
            List<UiaNotice> diffNotices = null;
            bool diffOverflowed = false;
            bool comparableDiff = false;
            bool needNewWatcher = false;
            lock (_stateLock)
            {
                if (showDiff)
                {
                    if (_watcher != null && _watcher.Hwnd == hwnd && previous != null && _watcher.LastSnapshotId == previous.SnapshotId)
                    {
                        diffNotices = _watcher.Drain(out diffOverflowed);
                        comparableDiff = true;
                    }
                    else
                    {
                        StopWatcherLocked();
                        needNewWatcher = true;
                    }
                }
                else
                {
                    StopWatcherLocked();
                }
            }

            string q = string.IsNullOrWhiteSpace(query) ? null : query.Trim().ToLowerInvariant();
            var rootRow = new TreeRowNode();
            var rowByRuntimeId = new Dictionary<string, string>(StringComparer.Ordinal);
            var visitedIds = new HashSet<string>(StringComparer.Ordinal);
            int visitedCount = 0;
            int maxVisits = Math.Max(900, maxNodes * 8);

            // Breadth-First Search ensures top-level dialog controls (Filename Edit, Save/Cancel buttons)
            // are captured BEFORE deep File Lists / Navigation Trees can exhaust maxNodes or timeBudgetMs.
            var queue = new Queue<WalkItem>();
            queue.Enqueue(new WalkItem { Element = root, Depth = 0, ParentRow = rootRow });

            while (queue.Count > 0)
            {
                if (isCancelled != null && isCancelled()) return snap;
                if (sw.ElapsedMilliseconds >= timeBudgetMs)
                {
                    snap.Truncated = true;
                    snap.TimedOut = true;
                    break;
                }
                if (snap.Items.Count >= maxNodes || visitedCount >= maxVisits)
                {
                    snap.Truncated = true;
                    break;
                }

                var cur = queue.Dequeue();
                var el = cur.Element;
                int depth = cur.Depth;
                if (depth > maxDepth)
                {
                    snap.Truncated = true;
                    continue;
                }
                visitedCount++;

                string rid = WindowDiffWatcher.FormatRuntimeId(CachedProp(el, AutomationElement.RuntimeIdProperty) as int[]);
                if (rid == null)
                {
                    try { rid = WindowDiffWatcher.FormatRuntimeId(el.GetRuntimeId()); }
                    catch (ElementNotAvailableException)
                    {
                        if (depth > 0)
                        {
                            snap.HasUnreadable = true;
                            cur.ParentRow.Children.Add(new TreeRowNode { Text = "[element unavailable]" });
                        }
                        continue;
                    }
                    catch { }
                }

                if (rid != null && !visitedIds.Add(rid)) continue;

                string fwId = (CachedProp(el, AutomationElement.FrameworkIdProperty) as string ?? "").Trim();
                if (!string.IsNullOrEmpty(fwId))
                {
                    if (string.IsNullOrEmpty(snap.FrameworkId) ||
                        (string.Equals(snap.FrameworkId, "Win32", StringComparison.OrdinalIgnoreCase) &&
                         !string.Equals(fwId, "Win32", StringComparison.OrdinalIgnoreCase)))
                    {
                        snap.FrameworkId = fwId;
                    }
                }

                string role = ControlTypeName(CachedProp(el, AutomationElement.ControlTypeProperty) as ControlType);
                bool offscreen = CachedFlag(el, AutomationElement.IsOffscreenProperty);
                if (depth > 0 && offscreen) continue;

                string name = (CachedProp(el, AutomationElement.NameProperty) as string ?? "").Trim();
                string helpText = (CachedProp(el, AutomationElement.HelpTextProperty) as string ?? "").Trim();
                string autoId = (CachedProp(el, AutomationElement.AutomationIdProperty) as string ?? "").Trim();
                bool enabled = CachedProp(el, AutomationElement.IsEnabledProperty) as bool? ?? true;
                bool focused = CachedFlag(el, AutomationElement.HasKeyboardFocusProperty);
                bool isPassword = CachedFlag(el, AutomationElement.IsPasswordProperty);

                var patterns = CollectPatterns(el);
                bool isInteractive = InteractiveRoles.Contains(role) || patterns.Length > 0;

                string value = null;
                bool hasValue = false;
                string valueWritable = null;
                if (CachedFlag(el, AutomationElement.IsValuePatternAvailableProperty))
                {
                    hasValue = true;
                    value = isPassword ? "(password redacted)" : (CachedProp(el, ValuePattern.ValueProperty) as string);
                    var ro = CachedProp(el, ValuePattern.IsReadOnlyProperty) as bool?;
                    if (ro.HasValue) valueWritable = ro.Value ? "false" : "true";
                }
                else if (CachedFlag(el, AutomationElement.IsRangeValuePatternAvailableProperty))
                {
                    hasValue = true;
                    var num = CachedProp(el, RangeValuePattern.ValueProperty);
                    if (num != null) value = Convert.ToString(num, CultureInfo.InvariantCulture);
                }
                else if (CachedFlag(el, AutomationElement.IsTogglePatternAvailableProperty))
                {
                    var ts = CachedProp(el, TogglePattern.ToggleStateProperty);
                    if (ts is ToggleState)
                    {
                        hasValue = true;
                        var tsv = (ToggleState)ts;
                        value = tsv == ToggleState.On ? "true" : (tsv == ToggleState.Off ? "false" : "mixed");
                    }
                }
                bool? selected = CachedFlag(el, AutomationElement.IsSelectionItemPatternAvailableProperty)
                    ? CachedProp(el, SelectionItemPattern.IsSelectedProperty) as bool? : null;
                bool? expanded = null;
                if (CachedFlag(el, AutomationElement.IsExpandCollapsePatternAvailableProperty))
                {
                    var ec = CachedProp(el, ExpandCollapsePattern.ExpandCollapseStateProperty);
                    if (ec is ExpandCollapseState)
                    {
                        var ecv = (ExpandCollapseState)ec;
                        if (ecv == ExpandCollapseState.Expanded) expanded = true;
                        else if (ecv == ExpandCollapseState.Collapsed) expanded = false;
                    }
                }

                Rect screenRect = Rect.Empty;
                var rawRect = CachedProp(el, AutomationElement.BoundingRectangleProperty);
                if (rawRect is Rect) screenRect = (Rect)rawRect;

                bool hasBox = !screenRect.IsEmpty && screenRect.Width > 1 && screenRect.Height > 1;
                int x1 = hasBox ? (int)Math.Round(screenRect.Left) - geom.ClientLeft : 0;
                int y1 = hasBox ? (int)Math.Round(screenRect.Top) - geom.ClientTop : 0;
                int x2 = hasBox ? (int)Math.Round(screenRect.Right) - geom.ClientLeft : 0;
                int y2 = hasBox ? (int)Math.Round(screenRect.Bottom) - geom.ClientTop : 0;
                bool inView = hasBox && (geom.ClientWidth <= 0 || geom.ClientHeight <= 0 || (x2 > 0 && y2 > 0 && x1 < geom.ClientWidth && y1 < geom.ClientHeight));

                bool retain = false;
                if (depth > 0 && inView)
                {
                    if (interactiveOnly)
                        retain = isInteractive || (role == "Text" && !string.IsNullOrEmpty(name) && name.Length <= 100);
                    else
                        retain = !ContainerRoles.Contains(role) || !string.IsNullOrEmpty(name) || hasValue || focused;

                    if (retain && q != null)
                    {
                        retain = name.ToLowerInvariant().Contains(q)
                            || role.ToLowerInvariant().Contains(q)
                            || autoId.ToLowerInvariant().Contains(q)
                            || (value != null && value.ToLowerInvariant().Contains(q));
                    }
                }

                TreeRowNode childParent = cur.ParentRow;
                if (retain)
                {
                    string refId = "@c" + (snap.Items.Count + 1);
                    int cx = (x1 + x2) / 2;
                    int cy = (y1 + y2) / 2;
                    string shortName = Trunc(name, 80);
                    string shortVal = value != null ? Trunc(value, 80) : null;
                    var entry = new RefEntry
                    {
                        RefId = refId,
                        Source = "uia",
                        Role = role,
                        Name = shortName,
                        Value = shortVal,
                        Enabled = enabled,
                        Interactive = isInteractive,
                        AutoId = Trunc(autoId, 60),
                        RuntimeId = rid,
                        Patterns = patterns,
                        ClientRect = new int[] { x1, y1, x2, y2 },
                        ClientCenter = new int[] { cx, cy },
                        LiveElement = el
                    };
                    snap.Items.Add(entry);
                    snap.ByRef[refId] = entry;
                    if (rid != null && !snap.ByRuntimeId.ContainsKey(rid)) snap.ByRuntimeId[rid] = entry;

                    string formatted = FormatRow(entry, focused, selected, expanded, valueWritable, helpText, includeBounds, geom);
                    var nodeRow = new TreeRowNode { Text = formatted };
                    cur.ParentRow.Children.Add(nodeRow);
                    if (rid != null && !rowByRuntimeId.ContainsKey(rid)) rowByRuntimeId[rid] = formatted;
                    childParent = nodeRow;
                }

                if (!includeMenus && role == "Menu")
                {
                    childParent.Children.Add(new TreeRowNode { Text = "[menu omitted; pass includeMenus:true]" });
                    continue;
                }

                if (depth >= maxDepth) continue;

                AutomationElement child = null;
                try { child = TreeWalker.ControlViewWalker.GetFirstChild(el, cache); }
                catch (ElementNotAvailableException)
                {
                    snap.HasUnreadable = true;
                    continue;
                }
                catch { continue; }

                bool capCollection = q == null && depth > 0 && LargeCollectionRoles.Contains(role);
                int childCap = capCollection ? DefaultCollectionChildCap : maxVisits;
                int enqueuedChildren = 0;

                while (child != null && snap.Items.Count < maxNodes && visitedCount < maxVisits)
                {
                    if (isCancelled != null && isCancelled()) return snap;
                    if (sw.ElapsedMilliseconds >= timeBudgetMs)
                    {
                        snap.Truncated = true;
                        snap.TimedOut = true;
                        break;
                    }
                    if (enqueuedChildren >= childCap)
                    {
                        snap.Truncated = true;
                        childParent.Children.Add(new TreeRowNode { Text = "[" + role + " items capped at " + childCap + "; pass query=\"...\" to search all]" });
                        break;
                    }
                    queue.Enqueue(new WalkItem { Element = child, Depth = depth + 1, ParentRow = childParent });
                    enqueuedChildren++;
                    try { child = TreeWalker.ControlViewWalker.GetNextSibling(child, cache); }
                    catch (ElementNotAvailableException)
                    {
                        snap.HasUnreadable = true;
                        break;
                    }
                    catch { break; }
                }
            }

            var rows = new List<string>();
            FlattenRows(rootRow, 0, rows);

            string fullTree = string.Join("\n", rows);
            if (snap.TimedOut)
                fullTree += (fullTree.Length > 0 ? "\n" : "") + "[truncated: UIA time budget " + timeBudgetMs + "ms reached; partial tree preserved]";
            else if (snap.Truncated)
                fullTree += (fullTree.Length > 0 ? "\n" : "") + "[truncated: maxNodes=" + maxNodes + ", maxDepth=" + maxDepth + "]";

            if (comparableDiff && !diffOverflowed && !snap.Truncated && !snap.HasUnreadable && diffNotices != null)
            {
                if (diffNotices.Count == 0)
                {
                    snap.TreeText = "[no UIA changes since last observation]";
                }
                else
                {
                    var diffLines = new List<string>();
                    foreach (var n in diffNotices)
                    {
                        string row;
                        if (n.RuntimeId != null && rowByRuntimeId.TryGetValue(n.RuntimeId, out row))
                        {
                            diffLines.Add("~ " + n.Kind + ": " + row);
                        }
                        else if (n.RuntimeId != null && previous != null && previous.ByRuntimeId.ContainsKey(n.RuntimeId))
                        {
                            var old = previous.ByRuntimeId[n.RuntimeId];
                            diffLines.Add("- " + n.Kind + ": [" + old.Role + "] " + Json.Quote(old.Name) + " (removed)");
                        }
                        else
                        {
                            diffLines.Add("~ " + n.Kind);
                        }
                    }
                    string diffText = string.Join("\n", diffLines);
                    if (diffText.Length < fullTree.Length)
                        snap.TreeText = diffText;
                    else
                        snap.TreeText = "Diff too large; showing full tree:\n" + fullTree;
                }
            }
            else
            {
                snap.TreeText = fullTree;
            }

            if (showDiff && !snap.Truncated && !snap.HasUnreadable && !snap.TimedOut && (isCancelled == null || !isCancelled()))
            {
                lock (_stateLock)
                {
                    if (needNewWatcher)
                    {
                        try { _watcher = new WindowDiffWatcher(hwnd, root, DiffWatchedProperties); }
                        catch { _watcher = null; }
                    }
                    if (_watcher != null && _watcher.Hwnd == hwnd)
                        _watcher.LastSnapshotId = snap.SnapshotId;
                }
            }

            if (snap.Items.Count == 0) snap.Source = "none";
            return snap;
        }

        private static void FlattenRows(TreeRowNode node, int indent, List<string> output)
        {
            if (node == null) return;
            foreach (var child in node.Children)
            {
                if (!string.IsNullOrEmpty(child.Text))
                    output.Add(new string(' ', indent * 2) + child.Text);
                FlattenRows(child, indent + 1, output);
            }
        }

        public Dictionary<string, object> ExecutePatternAction(
            IntPtr hwnd,
            RefEntry entry,
            string actionName,
            object argument)
        {
            if (entry.LiveElement == null)
            {
                throw new HelperFailure("UNSUPPORTED", "引用 " + entry.RefId + " 来自 OCR 视觉识别，无 UIA 活控件对象，请使用 click/type 坐标动作。");
            }
            string act = (actionName ?? "").Trim();
            var el = entry.LiveElement;
            try
            {
                string lower = act.ToLowerInvariant();
                if (lower == "invoke" || lower == "default")
                {
                    return TryInvokeDefault(el, entry);
                }
                if (lower == "invoke.invoke")
                {
                    var p = (InvokePattern)el.GetCurrentPattern(InvokePattern.Pattern);
                    p.Invoke();
                    return PatternOk("Invoke.Invoke", entry);
                }
                if (lower == "toggle" || lower == "toggle.toggle")
                {
                    var p = (TogglePattern)el.GetCurrentPattern(TogglePattern.Pattern);
                    p.Toggle();
                    return PatternOk("Toggle.Toggle", entry);
                }
                if (lower == "select" || lower == "selectionitem.select")
                {
                    var p = (SelectionItemPattern)el.GetCurrentPattern(SelectionItemPattern.Pattern);
                    p.Select();
                    return PatternOk("SelectionItem.Select", entry);
                }
                if (lower == "selectionitem.addtoselection")
                {
                    var p = (SelectionItemPattern)el.GetCurrentPattern(SelectionItemPattern.Pattern);
                    p.AddToSelection();
                    return PatternOk("SelectionItem.AddToSelection", entry);
                }
                if (lower == "selectionitem.removefromselection")
                {
                    var p = (SelectionItemPattern)el.GetCurrentPattern(SelectionItemPattern.Pattern);
                    p.RemoveFromSelection();
                    return PatternOk("SelectionItem.RemoveFromSelection", entry);
                }
                if (lower == "expand" || lower == "expandcollapse.expand")
                {
                    var p = (ExpandCollapsePattern)el.GetCurrentPattern(ExpandCollapsePattern.Pattern);
                    p.Expand();
                    return PatternOk("ExpandCollapse.Expand", entry);
                }
                if (lower == "collapse" || lower == "expandcollapse.collapse")
                {
                    var p = (ExpandCollapsePattern)el.GetCurrentPattern(ExpandCollapsePattern.Pattern);
                    p.Collapse();
                    return PatternOk("ExpandCollapse.Collapse", entry);
                }
                if (lower == "scroll_item" || lower == "scrollitem.scrollintoview")
                {
                    var p = (ScrollItemPattern)el.GetCurrentPattern(ScrollItemPattern.Pattern);
                    p.ScrollIntoView();
                    return PatternOk("ScrollItem.ScrollIntoView", entry);
                }
                if (lower == "set_value" || lower == "value.setvalue")
                {
                    string val = argument == null ? "" : Convert.ToString(argument, CultureInfo.InvariantCulture);
                    object vpObj;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj))
                    {
                        ((ValuePattern)vpObj).SetValue(val);
                        return PatternOk("Value.SetValue", entry);
                    }
                    object rvpObj;
                    double num;
                    if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out rvpObj) && double.TryParse(val, NumberStyles.Float, CultureInfo.InvariantCulture, out num))
                    {
                        ((RangeValuePattern)rvpObj).SetValue(num);
                        return PatternOk("RangeValue.SetValue", entry);
                    }
                    throw new HelperFailure("UNSUPPORTED", "控件 " + entry.RefId + " 不支持 ValuePattern/RangeValuePattern，可改用 type 动作。");
                }
                if (lower == "rangevalue.setvalue")
                {
                    double num = Convert.ToDouble(argument, CultureInfo.InvariantCulture);
                    var p = (RangeValuePattern)el.GetCurrentPattern(RangeValuePattern.Pattern);
                    p.SetValue(num);
                    return PatternOk("RangeValue.SetValue", entry);
                }
                if (lower == "select_text" || lower == "text.selecttext")
                {
                    string needle = argument == null ? "" : Convert.ToString(argument, CultureInfo.InvariantCulture);
                    var tp = (TextPattern)el.GetCurrentPattern(TextPattern.Pattern);
                    var range = tp.DocumentRange.FindText(needle, false, false);
                    if (range == null) throw new HelperFailure("TEXT_NOT_FOUND", "控件文本中未找到: " + needle);
                    range.Select();
                    return PatternOk("Text.SelectText", entry);
                }
                if (lower == "scroll.setscrollpercent")
                {
                    var p = (ScrollPattern)el.GetCurrentPattern(ScrollPattern.Pattern);
                    var d = argument as Dictionary<string, object>;
                    double hx = d != null ? (Args.NullableDouble(d, "horizontalPercent") ?? ScrollPattern.NoScroll) : ScrollPattern.NoScroll;
                    double vy = d != null ? (Args.NullableDouble(d, "verticalPercent") ?? ScrollPattern.NoScroll) : ScrollPattern.NoScroll;
                    p.SetScrollPercent(hx, vy);
                    return PatternOk("Scroll.SetScrollPercent", entry);
                }
                if (lower == "window.close")
                {
                    var p = (WindowPattern)el.GetCurrentPattern(WindowPattern.Pattern);
                    p.Close();
                    return PatternOk("Window.Close", entry);
                }
                if (lower == "virtualizeditem.realize")
                {
                    var p = (VirtualizedItemPattern)el.GetCurrentPattern(VirtualizedItemPattern.Pattern);
                    p.Realize();
                    return PatternOk("VirtualizedItem.Realize", entry);
                }
                throw new HelperFailure("UNSUPPORTED", "不支持的 UIA Pattern 动作: " + actionName);
            }
            catch (HelperFailure) { throw; }
            catch (ElementNotAvailableException)
            {
                throw new HelperFailure("STALE_SNAPSHOT", "控件 " + entry.RefId + " 已失效，请重新 computer_observe。");
            }
            catch (InvalidOperationException ex)
            {
                throw new HelperFailure("UNSUPPORTED", "控件 " + entry.RefId + " 不支持 " + actionName + ": " + ex.Message);
            }
            catch (Exception ex)
            {
                throw new HelperFailure("PATTERN_FAILED", "UIA 动作 " + actionName + " 失败: " + ex.Message);
            }
        }

        private static Dictionary<string, object> TryInvokeDefault(AutomationElement el, RefEntry entry)
        {
            object p;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p))
            {
                ((InvokePattern)p).Invoke();
                return PatternOk("Invoke.Invoke", entry);
            }
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p))
            {
                ((SelectionItemPattern)p).Select();
                return PatternOk("SelectionItem.Select", entry);
            }
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p))
            {
                ((TogglePattern)p).Toggle();
                return PatternOk("Toggle.Toggle", entry);
            }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p))
            {
                var ec = (ExpandCollapsePattern)p;
                if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand();
                else ec.Collapse();
                return PatternOk("ExpandCollapse", entry);
            }
            throw new HelperFailure("UNSUPPORTED", "控件 " + entry.RefId + " 没有可用的默认 UIA Pattern（可改用 click 动作）。");
        }

        private static Dictionary<string, object> PatternOk(string pattern, RefEntry entry)
        {
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "mode", "uia_pattern" },
                { "disruptionLevel", 4 },
                { "pattern", pattern },
                { "ref", entry.RefId },
                { "control", entry.Name },
                { "client", entry.ClientCenter }
            };
        }

        private static object CachedProp(AutomationElement el, AutomationProperty prop)
        {
            try
            {
                object val = el.GetCachedPropertyValue(prop, true);
                if (val == AutomationElement.NotSupported) return null;
                return val;
            }
            catch { return null; }
        }

        private static bool CachedFlag(AutomationElement el, AutomationProperty prop)
        {
            object val = CachedProp(el, prop);
            return val is bool && (bool)val;
        }

        private static string[] CollectPatterns(AutomationElement el)
        {
            var list = new List<string>(4);
            if (CachedFlag(el, AutomationElement.IsInvokePatternAvailableProperty)) list.Add("Invoke");
            if (CachedFlag(el, AutomationElement.IsTogglePatternAvailableProperty)) list.Add("Toggle");
            if (CachedFlag(el, AutomationElement.IsSelectionItemPatternAvailableProperty)) list.Add("SelectionItem");
            if (CachedFlag(el, AutomationElement.IsExpandCollapsePatternAvailableProperty)) list.Add("ExpandCollapse");
            if (CachedFlag(el, AutomationElement.IsScrollItemPatternAvailableProperty)) list.Add("ScrollItem");
            if (CachedFlag(el, AutomationElement.IsValuePatternAvailableProperty)) list.Add("Value");
            if (CachedFlag(el, AutomationElement.IsRangeValuePatternAvailableProperty)) list.Add("RangeValue");
            if (CachedFlag(el, AutomationElement.IsScrollPatternAvailableProperty)) list.Add("Scroll");
            if (CachedFlag(el, AutomationElement.IsTransformPatternAvailableProperty)) list.Add("Transform");
            if (CachedFlag(el, AutomationElement.IsWindowPatternAvailableProperty)) list.Add("Window");
            if (CachedFlag(el, AutomationElement.IsTextPatternAvailableProperty)) list.Add("Text");
            if (CachedFlag(el, AutomationElement.IsVirtualizedItemPatternAvailableProperty)) list.Add("VirtualizedItem");
            return list.ToArray();
        }

        private static string FormatRow(
            RefEntry entry,
            bool focused,
            bool? selected,
            bool? expanded,
            string valueWritable,
            string helpText,
            bool includeBounds,
            WindowGeometry geom)
        {
            var sb = new StringBuilder();
            sb.Append("- [").Append(entry.RefId).Append("] ").Append(entry.Role);
            if (!entry.Enabled) sb.Append(" disabled");
            if (focused) sb.Append(" focused");
            if (selected.HasValue) sb.Append(" selected=").Append(selected.Value ? "true" : "false");
            if (expanded.HasValue) sb.Append(" expanded=").Append(expanded.Value ? "true" : "false");
            if (valueWritable != null) sb.Append(" writable=").Append(valueWritable);
            if (!string.IsNullOrEmpty(entry.Name)) sb.Append(' ').Append(Json.Quote(entry.Name));
            if (entry.Value != null) sb.Append(" = ").Append(Json.Quote(entry.Value));
            if (!string.IsNullOrEmpty(helpText) && helpText != entry.Name) sb.Append(" help=").Append(Json.Quote(Trunc(helpText, 40)));
            if (!string.IsNullOrEmpty(entry.AutoId)) sb.Append(" id=").Append(Json.Quote(entry.AutoId));
            if (entry.Patterns != null && entry.Patterns.Length > 0)
            {
                sb.Append(" [").Append(string.Join(",", entry.Patterns)).Append(']');
            }
            if (includeBounds && entry.ClientCenter != null && geom.ClientWidth > 0 && geom.ClientHeight > 0)
            {
                int nx = Math.Max(0, Math.Min(999, (int)Math.Round(entry.ClientCenter[0] * 1000.0 / geom.ClientWidth)));
                int ny = Math.Max(0, Math.Min(999, (int)Math.Round(entry.ClientCenter[1] * 1000.0 / geom.ClientHeight)));
                sb.Append(" @(").Append(nx).Append(',').Append(ny).Append(')');
            }
            return sb.ToString();
        }

        private static string Trunc(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "";
            string clean = s.Replace("\r", " ").Replace("\n", " ");
            return clean.Length <= max ? clean : clean.Substring(0, max - 1) + "…";
        }

        private static string ControlTypeName(ControlType type)
        {
            if (type == null) return "Other";
            if (type == ControlType.Button) return "Button";
            if (type == ControlType.Edit) return "Edit";
            if (type == ControlType.Document) return "Document";
            if (type == ControlType.Text) return "Text";
            if (type == ControlType.CheckBox) return "CheckBox";
            if (type == ControlType.RadioButton) return "RadioButton";
            if (type == ControlType.ComboBox) return "ComboBox";
            if (type == ControlType.List) return "List";
            if (type == ControlType.ListItem) return "ListItem";
            if (type == ControlType.Tree) return "Tree";
            if (type == ControlType.TreeItem) return "TreeItem";
            if (type == ControlType.Tab) return "Tab";
            if (type == ControlType.TabItem) return "TabItem";
            if (type == ControlType.Menu) return "Menu";
            if (type == ControlType.MenuBar) return "MenuBar";
            if (type == ControlType.MenuItem) return "MenuItem";
            if (type == ControlType.Hyperlink) return "Hyperlink";
            if (type == ControlType.Image) return "Image";
            if (type == ControlType.Slider) return "Slider";
            if (type == ControlType.Spinner) return "Spinner";
            if (type == ControlType.ScrollBar) return "ScrollBar";
            if (type == ControlType.SplitButton) return "SplitButton";
            if (type == ControlType.Table) return "Table";
            if (type == ControlType.DataGrid) return "DataGrid";
            if (type == ControlType.DataItem) return "DataItem";
            if (type == ControlType.ToolBar) return "ToolBar";
            if (type == ControlType.Window) return "Window";
            if (type == ControlType.Pane) return "Pane";
            if (type == ControlType.Group) return "Group";
            if (type == ControlType.Custom) return "Custom";
            return "Other";
        }

        private void StopWatcherLocked()
        {
            if (_watcher != null)
            {
                try { _watcher.Dispose(); } catch { }
                _watcher = null;
            }
        }

        private void StopWatcher()
        {
            lock (_stateLock)
            {
                StopWatcherLocked();
            }
        }

        public void Dispose()
        {
            StopWatcher();
        }
    }
}
