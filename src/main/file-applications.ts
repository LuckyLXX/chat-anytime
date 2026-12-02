import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { FileApplicationInfo } from "../shared/protocol.js";

/**
 * Windows Shell 关联处理器查询与唤起脚本（参考 deepseek-harness 的 native-command 实现）。
 * 通过 Win32 SHAssocEnumHandlers + AssocQueryString 读取与资源管理器「打开方式」完全一致
 * 的系统注册应用列表，提取 32×32 PNG 图标，并经 IHandler.Invoke 精准启动而不改系统默认关联。
 */
const WINDOWS_ASSOCIATIONS_CS = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class PiDesktopFileAssociations {
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IEnumHandlers {
    [PreserveSig] int Next(uint count, out IHandler handler, out uint fetched);
  }
  [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IHandler {
    void GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
    [PreserveSig] int IsRecommended();
    void MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
    void Invoke(IDataObject data);
    void CreateInvoker(IDataObject data, [MarshalAs(UnmanagedType.Interface)] out object invoker);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItem {
    void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IDataObject data);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHAssocEnumHandlers(string extension, uint filter, out IEnumHandlers handlers);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int AssocQueryString(uint flags, uint kind, string association, string extra, StringBuilder output, ref uint size);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHDefExtractIcon(string path, int index, uint flags, out IntPtr large, out IntPtr small, uint size);
  [DllImport("user32.dll")]
  static extern bool DestroyIcon(IntPtr icon);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int SHLoadIndirectString(string source, StringBuilder output, uint size, IntPtr reserved);
  [DllImport("shlwapi.dll", PreserveSig = false)]
  static extern void SHCreateThreadRef(IntPtr count, out IntPtr reference);
  [DllImport("shlwapi.dll", PreserveSig = false)]
  static extern void SHSetThreadRef(IntPtr reference);
  [DllImport("shell32.dll")]
  static extern void SHSetInstanceExplorer(IntPtr reference);
  [StructLayout(LayoutKind.Sequential)]
  struct Message {
    public IntPtr window;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public int x, y;
    public uint reserved;
  }
  [DllImport("user32.dll", SetLastError = true)]
  static extern UIntPtr SetTimer(IntPtr window, UIntPtr id, uint milliseconds, IntPtr callback);
  [DllImport("user32.dll", SetLastError = true)]
  static extern bool KillTimer(IntPtr window, UIntPtr id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  static extern bool TranslateMessage(ref Message message);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr DispatchMessage(ref Message message);

  static void WithShellLifetime(Action action) {
    IntPtr count = Marshal.AllocHGlobal(sizeof(int));
    IntPtr reference = IntPtr.Zero;
    try {
      Marshal.WriteInt32(count, 0);
      SHCreateThreadRef(count, out reference);
      SHSetThreadRef(reference);
      SHSetInstanceExplorer(reference);
      int owned = Marshal.ReadInt32(count);
      try { action(); }
      finally {
        if (Marshal.ReadInt32(count) > owned) {
          UIntPtr timer = SetTimer(IntPtr.Zero, UIntPtr.Zero, 10, IntPtr.Zero);
          if (timer != UIntPtr.Zero) {
            try {
              int deadline = Environment.TickCount + 3000;
              while (Marshal.ReadInt32(count) > owned && Environment.TickCount < deadline) {
                Message message;
                if (GetMessage(out message, IntPtr.Zero, 0, 0) <= 0) break;
                TranslateMessage(ref message);
                DispatchMessage(ref message);
              }
            } finally { KillTimer(IntPtr.Zero, timer); }
          }
        }
      }
    } finally {
      SHSetInstanceExplorer(IntPtr.Zero);
      SHSetThreadRef(IntPtr.Zero);
      int remaining = reference == IntPtr.Zero ? 0 : Marshal.Release(reference);
      if (remaining == 0) Marshal.FreeHGlobal(count);
    }
  }

  public sealed class Application {
    public string id;
    public string name;
    public string icon;
    public bool @default;
  }
  static string Associated(string extension, uint kind) {
    uint size = 0;
    AssocQueryString(0, kind, extension, null, null, ref size);
    if (size == 0) return null;
    var text = new StringBuilder((int)size);
    return AssocQueryString(0, kind, extension, null, text, ref size) == 0 ? text.ToString() : null;
  }
  static string ResolveIndirectIcon(string source) {
    var output = new StringBuilder(1024);
    return SHLoadIndirectString(source, output, (uint)output.Capacity, IntPtr.Zero) == 0 ? output.ToString() : null;
  }
  static string PngFromIconSource(string source, int index) {
    IntPtr large = IntPtr.Zero, small = IntPtr.Zero;
    try {
      if (Path.GetExtension(source).Equals(".png", StringComparison.OrdinalIgnoreCase)) {
        using (var original = Image.FromFile(source))
        using (var resized = new Bitmap(original, new Size(32, 32)))
        using (var stream = new MemoryStream()) {
          resized.Save(stream, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
      }
      if (SHDefExtractIcon(source, index, 0, out large, out small, 32) != 0 || large == IntPtr.Zero) return null;
      using (var image = Icon.FromHandle(large))
      using (var bitmap = image.ToBitmap())
      using (var stream = new MemoryStream()) {
        bitmap.Save(stream, ImageFormat.Png);
        return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
      }
    } catch (Exception) {
      return null;
    } finally {
      if (large != IntPtr.Zero) DestroyIcon(large);
      if (small != IntPtr.Zero) DestroyIcon(small);
    }
  }
  static string IconData(IHandler handler, string id) {
    string source = null; int index = 0;
    try { handler.GetIconLocation(out source, out index); } catch (Exception) { }
    if (!String.IsNullOrEmpty(source)) {
      source = Environment.ExpandEnvironmentVariables(source);
      if (source.StartsWith("@{", StringComparison.Ordinal) && source.EndsWith("}", StringComparison.Ordinal)) {
        var resolved = ResolveIndirectIcon(source);
        if (!String.IsNullOrEmpty(resolved)) source = resolved;
      }
      var icon = PngFromIconSource(source, index);
      if (icon != null) return icon;
    }
    return String.IsNullOrEmpty(id) || String.Equals(id, source, StringComparison.OrdinalIgnoreCase)
      ? null
      : PngFromIconSource(id, 0);
  }
  static void Visit(string path, Action<IHandler> visit) {
    var extension = Path.GetExtension(path);
    if (extension.Length == 0) return;
    IEnumHandlers handlers;
    SHAssocEnumHandlers(extension, 0, out handlers);
    try {
      while (true) {
        IHandler handler; uint fetched;
        int result = handlers.Next(1, out handler, out fetched);
        Marshal.ThrowExceptionForHR(result);
        if (result != 0 || fetched == 0) break;
        try { visit(handler); } finally { Marshal.FinalReleaseComObject(handler); }
      }
    } finally { Marshal.FinalReleaseComObject(handlers); }
  }
  public static Application[] List(string path) {
    var extension = Path.GetExtension(path);
    var executable = extension.Length == 0 ? null : Associated(extension, 2);
    var appId = extension.Length == 0 ? null : Associated(extension, 21);
    var apps = new List<Application>();
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    Visit(path, delegate(IHandler handler) {
      string id, name;
      handler.GetName(out id); handler.GetUIName(out name);
      if (String.IsNullOrWhiteSpace(id) || String.IsNullOrWhiteSpace(name)) return;
      if (!seen.Add(id)) return;
      apps.Add(new Application {
        id = id,
        name = name,
        icon = IconData(handler, id),
        @default = String.Equals(id, executable, StringComparison.OrdinalIgnoreCase) || String.Equals(id, appId, StringComparison.OrdinalIgnoreCase)
      });
    });
    return apps.ToArray();
  }
  public static void Open(string path, string application) {
    WithShellLifetime(delegate { OpenRegistered(path, application); });
  }
  static void OpenRegistered(string path, string application) {
    bool opened = false;
    Visit(path, delegate(IHandler handler) {
      string id; handler.GetName(out id);
      if (opened || !String.Equals(id, application, StringComparison.OrdinalIgnoreCase)) return;
      var iid = typeof(IShellItem).GUID;
      IShellItem item;
      SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
      IDataObject data = null;
      try {
        var bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
        var dataIid = typeof(IDataObject).GUID;
        item.BindToHandler(IntPtr.Zero, ref bhid, ref dataIid, out data);
        handler.Invoke(data);
        opened = true;
      } finally {
        if (data != null) Marshal.FinalReleaseComObject(data);
        Marshal.FinalReleaseComObject(item);
      }
    });
    if (!opened) throw new InvalidOperationException("所选应用未注册该文件类型");
  }
}
`;

export type PowerShellScriptRunner = (scriptContent: string, timeoutMs: number) => Promise<string>;

async function defaultRunPowerShellScript(scriptContent: string, timeoutMs: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pidesktop-file-apps-"));
  const scriptPath = join(dir, "assoc.ps1");
  try {
    await writeFile(scriptPath, scriptContent, "utf8");
    return await new Promise<string>((resolvePromise, rejectPromise) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", scriptPath],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
        (error, stdout, stderr) => {
          if (error) {
            const detail = stderr?.trim() || error.message;
            rejectPromise(new Error(detail));
            return;
          }
          resolvePromise(stdout ?? "");
        }
      );
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function buildWindowsAssociationsScript(filePath: string, applicationId: string | null): string {
  const encodedPath = Buffer.from(filePath, "utf8").toString("base64");
  const encodedApp = Buffer.from(applicationId ?? "", "utf8").toString("base64");
  const action = applicationId === null
    ? "ConvertTo-Json -InputObject @([PiDesktopFileAssociations]::List($path)) -Depth 4 -Compress"
    : "[PiDesktopFileAssociations]::Open($path, $application)";
  return `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -ReferencedAssemblies System,System.Core,System.Drawing -TypeDefinition @'
${WINDOWS_ASSOCIATIONS_CS}
'@
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$application = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedApp}'))
${action}
`;
}

/** 解析 Windows Shell 关联查询 JSON，过滤无效项、按 id 去重并把默认应用置顶。 */
export function parseWindowsApplicationsJson(raw: string): FileApplicationInfo[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const seen = new Set<string>();
  const apps: FileApplicationInfo[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!id || !name) continue;
    const dedupeKey = id.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const icon = typeof item.icon === "string" && item.icon.startsWith("data:image/png;base64,") ? item.icon : undefined;
    const isDefault = item.default === true || item.isDefault === true;
    apps.push({ id, name, ...(icon ? { icon } : {}), ...(isDefault ? { isDefault: true } : {}) });
  }
  // 默认应用置顶，其余保留系统注册顺序。
  apps.sort((left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)));
  return apps;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 128;
const QUERY_TIMEOUT_MS = 8_000;
const OPEN_TIMEOUT_MS = 12_000;

export interface FileApplicationsServiceOptions {
  platform?: NodeJS.Platform;
  runScript?: PowerShellScriptRunner;
  now?: () => number;
}

export class FileApplicationsService {
  private readonly platform: NodeJS.Platform;
  private readonly runScript: PowerShellScriptRunner;
  private readonly now: () => number;
  private readonly cache = new Map<string, { apps: FileApplicationInfo[]; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<FileApplicationInfo[]>>();

  constructor(options: FileApplicationsServiceOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.runScript = options.runScript ?? defaultRunPowerShellScript;
    this.now = options.now ?? Date.now;
  }

  /** 按扩展名查询系统已关联的打开方式（带 5 分钟缓存与单飞去重）；非 Windows 返回空数组。 */
  async listApplications(absolutePath: string): Promise<FileApplicationInfo[]> {
    if (this.platform !== "win32") return [];
    const ext = extname(absolutePath).toLowerCase();
    if (!ext) return [];
    const now = this.now();
    const cached = this.cache.get(ext);
    if (cached && cached.expiresAt > now) return cached.apps;

    const existing = this.inFlight.get(ext);
    if (existing) return existing;

    const pending = (async (): Promise<FileApplicationInfo[]> => {
      try {
        const stdout = await this.runScript(buildWindowsAssociationsScript(absolutePath, null), QUERY_TIMEOUT_MS);
        const apps = parseWindowsApplicationsJson(stdout);
        if (this.cache.size >= CACHE_MAX_ENTRIES) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey !== undefined) this.cache.delete(oldestKey);
        }
        this.cache.set(ext, { apps, expiresAt: this.now() + CACHE_TTL_MS });
        return apps;
      } catch {
        // 关联查询失败不阻断用户操作：回退到“用默认应用打开”。
        return [];
      } finally {
        this.inFlight.delete(ext);
      }
    })();
    this.inFlight.set(ext, pending);
    return pending;
  }

  /** 用用户选中的关联应用打开文件（不改变系统默认关联）。 */
  async openWithApplication(absolutePath: string, appId: string): Promise<void> {
    if (this.platform !== "win32") throw new Error("当前操作系统暂不支持指定打开方式");
    const trimmedAppId = appId.trim();
    if (!trimmedAppId) throw new Error("打开方式参数无效");
    await this.runScript(buildWindowsAssociationsScript(absolutePath, trimmedAppId), OPEN_TIMEOUT_MS);
  }
}
