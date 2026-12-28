#!/usr/bin/env node
/**
 * 编译 PiDesktop 原生 Windows 桌面自动化 Helper（C# .NET Framework 4.8，零 NuGet / 零 Python 依赖）。
 *
 * 产出：resources/tools/desktop-helper.exe（~100KB 单体可执行文件）
 * 机制：
 * - 仅在 Windows 下编译；非 Windows 平台静默跳过。
 * - 自动探测 Visual Studio Roslyn csc.exe（支持新 C# 语法），未装 VS 时回退系统内置
 *   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe（100% Win10/11 零工具链可用）。
 * - 增量哈希校验：源码与编译器未变且目标 exe 存在时直接跳过（<15ms）；传 `--force` 强制重编。
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const SRC_DIR = join(ROOT, "native", "desktop-helper");
const OUT_DIR = join(ROOT, "resources", "tools");
const OUT_EXE = join(OUT_DIR, "desktop-helper.exe");
const STAMP_FILE = join(ROOT, "native", "desktop-helper", ".build-stamp");

const force = process.argv.includes("--force");

if (process.platform !== "win32") {
  console.log("[desktop-helper] non-Windows platform, skipping native build.");
  process.exit(0);
}

function findCsc() {
  const candidates = [];
  // 1) vswhere (works on GitHub Actions windows-latest and local VS installs)
  const vswhere = join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (existsSync(vswhere)) {
    try {
      const installPath = execFileSync(vswhere, ["-latest", "-requires", "Microsoft.Component.MSBuild", "-property", "installationPath"], {
        encoding: "utf8",
        windowsHide: true
      }).trim();
      if (installPath) {
        candidates.push(join(installPath, "MSBuild", "Current", "Bin", "Roslyn", "csc.exe"));
      }
    } catch {
      // ignore
    }
  }
  // 2) Common Visual Studio / custom VS locations
  for (const root of ["D:\\vsstudio", "C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise", "C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional", "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community"]) {
    candidates.push(join(root, "MSBuild", "Current", "Bin", "Roslyn", "csc.exe"));
  }
  // 3) Windows built-in .NET Framework 4.8 C# compiler (always present on Win10/11)
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  candidates.push(join(sysRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"));

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error("未找到 C# 编译器 csc.exe（需要 Windows .NET Framework 4.8 或 Visual Studio）");
}

function listSources() {
  return readdirSync(SRC_DIR)
    .filter((f) => f.endsWith(".cs"))
    .sort()
    .map((f) => join(SRC_DIR, f));
}

function computeHash(csc, sources) {
  const h = createHash("sha256");
  h.update(csc);
  h.update("\0");
  for (const s of sources) {
    h.update(s);
    h.update("\0");
    h.update(readFileSync(s));
    h.update("\0");
  }
  return h.digest("hex");
}

const csc = findCsc();
const sources = listSources();
if (sources.length === 0) throw new Error(`未找到源码文件：${SRC_DIR}`);

const digest = computeHash(csc, sources);
if (!force && existsSync(OUT_EXE) && existsSync(STAMP_FILE) && readFileSync(STAMP_FILE, "utf8").trim() === digest) {
  console.log("[desktop-helper] up-to-date (cached)");
  process.exit(0);
}

const sysRoot = process.env.SystemRoot || "C:\\Windows";
const fxDir = join(sysRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
const winMetaDir = join(sysRoot, "System32", "WinMetadata");

const refs = [
  join(fxDir, "WPF", "UIAutomationClient.dll"),
  join(fxDir, "WPF", "UIAutomationTypes.dll"),
  join(fxDir, "WPF", "WindowsBase.dll"),
  join(fxDir, "System.Drawing.dll"),
  join(fxDir, "System.Windows.Forms.dll"),
  join(fxDir, "System.Runtime.dll"),
  join(fxDir, "System.Runtime.WindowsRuntime.dll"),
  join(fxDir, "Microsoft.CSharp.dll"),
  join(winMetaDir, "Windows.Foundation.winmd"),
  join(winMetaDir, "Windows.Graphics.winmd"),
  join(winMetaDir, "Windows.Media.winmd"),
  join(winMetaDir, "Windows.Globalization.winmd"),
  join(winMetaDir, "Windows.Storage.winmd")
];

const missingRefs = refs.filter((r) => !existsSync(r));
if (missingRefs.length > 0) {
  throw new Error(`缺少 Windows .NET 4.8 / WinMetadata 依赖：\n${missingRefs.join("\n")}`);
}

mkdirSync(OUT_DIR, { recursive: true });
// Clean up any stale temp/old helper binaries left from earlier locked swaps
for (const name of readdirSync(OUT_DIR)) {
  if (/desktop-helper\.(tmp|old)\.\d+\.exe$/iu.test(name) || /_desktop-helper\.exe$/iu.test(name)) {
    try { rmSync(join(OUT_DIR, name), { force: true }); } catch { /* still in use by old process */ }
  }
}

const TMP_EXE = join(OUT_DIR, `desktop-helper.tmp.${process.pid}.exe`);
const args = [
  "/nologo",
  "/target:exe",
  "/platform:x64",
  "/optimize+",
  "/unsafe+",
  `/out:${TMP_EXE}`,
  ...refs.map((r) => `/r:${r}`),
  ...sources
];

const started = Date.now();
console.log(`[desktop-helper] compiling ${sources.length} files with ${csc}…`);
try {
  execFileSync(csc, args, { stdio: "inherit", windowsHide: true });
} catch (err) {
  try { rmSync(TMP_EXE, { force: true }); } catch { /* ignore */ }
  console.error("[desktop-helper] compilation failed");
  process.exit(1);
}

// Atomic hot-swap on Windows: even if an older desktop-helper.exe process is running,
// Windows allows renaming a running executable within the same directory before placing the new binary.
if (existsSync(OUT_EXE)) {
  try {
    rmSync(OUT_EXE, { force: true });
  } catch {
    const OLD_EXE = join(OUT_DIR, `desktop-helper.old.${Date.now()}.exe`);
    renameSync(OUT_EXE, OLD_EXE);
  }
}
renameSync(TMP_EXE, OUT_EXE);
writeFileSync(STAMP_FILE, `${digest}\n`, "utf8");
console.log(`[desktop-helper] built ${OUT_EXE} in ${((Date.now() - started) / 1000).toFixed(2)}s`);
