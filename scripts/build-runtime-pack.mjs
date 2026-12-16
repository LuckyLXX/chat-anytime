#!/usr/bin/env node
/**
 * 构建 ChatAnyTime 独立运行时扩展包（Windows x64）：
 *   支持按组件独立拆包（git / python / node），用户缺哪项只需下载对应子包；也支持 `--with-full` 附加三合一离线整包。
 *
 * 用法：
 *   node scripts/build-runtime-pack.mjs [--version=1.0.1] [--only=git,python,node] [--with-full] [--upload=http://10.x.x.x:9000] [--skip-smoke]
 *
 * 产出（默认拆分 3 个独立子包）：
 *   dist/chatanytime-runtime-git-win-x64-<version>.zip
 *   dist/chatanytime-runtime-python-win-x64-<version>.zip
 *   dist/chatanytime-runtime-node-win-x64-<version>.zip
 *   dist/chatanytime-runtime-win-x64-<version>.zip（仅开启 --with-full 且包含全部 3 项时）
 *   dist/runtime-pack-meta.json
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const LOCK_PATH = join(here, "runtime-pack.lock.json");
const CACHE_DIR = join(ROOT, ".cache", "runtime-pack");
const DIST_DIR = join(ROOT, "dist");

const ALL_COMPONENTS = ["git", "python", "node"];

function parseArgs(argv) {
  const opts = {
    version: "",
    upload: "",
    skipSmoke: false,
    withFull: false,
    only: [...ALL_COMPONENTS]
  };
  for (const arg of argv) {
    if (arg.startsWith("--version=")) opts.version = arg.slice("--version=".length).trim();
    else if (arg.startsWith("--upload=")) opts.upload = arg.slice("--upload=".length).trim().replace(/\/+$/u, "");
    else if (arg === "--skip-smoke") opts.skipSmoke = true;
    else if (arg === "--with-full") opts.withFull = true;
    else if (arg.startsWith("--only=")) {
      const raw = arg.slice("--only=".length).trim().toLowerCase();
      if (!raw || raw === "all") {
        opts.only = [...ALL_COMPONENTS];
      } else {
        const picked = raw
          .split(/[,\s]+/u)
          .map((s) => s.trim())
          .filter(Boolean);
        const invalid = picked.filter((c) => !ALL_COMPONENTS.includes(c));
        if (invalid.length > 0) {
          throw new Error(`未知组件：${invalid.join(", ")}（仅支持 ${ALL_COMPONENTS.join(" / ")} 或 all）`);
        }
        opts.only = ALL_COMPONENTS.filter((c) => picked.includes(c));
      }
    }
  }
  if (opts.only.length === 0) {
    throw new Error("至少需要构建一个组件（git / python / node）");
  }
  return opts;
}

function tarExecutable() {
  if (process.platform === "win32") {
    const builtIn = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (existsSync(builtIn)) return builtIn;
  }
  return "tar";
}

async function computeSha256(filePath) {
  return new Promise((res, rej) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rej);
    stream.on("end", () => res(hash.digest("hex")));
  });
}

async function fetchJson(url) {
  const headers = { "User-Agent": "ChatAnyTime-RuntimePack-Builder", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function fetchText(url) {
  const headers = { "User-Agent": "ChatAnyTime-RuntimePack-Builder" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

async function downloadCached(url, fileName, expectedSha256) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const target = join(CACHE_DIR, fileName);
  if (existsSync(target)) {
    if (!expectedSha256) {
      console.log(`[cache] 命中 ${fileName}`);
      return target;
    }
    const actual = await computeSha256(target);
    if (actual === expectedSha256.toLowerCase()) {
      console.log(`[cache] 命中并通过 SHA256 校验：${fileName}`);
      return target;
    }
    rmSync(target, { force: true });
  }

  console.log(`[download] ${url}`);
  const headers = { "User-Agent": "ChatAnyTime-RuntimePack-Builder" };
  if (process.env.GITHUB_TOKEN && url.includes("github.com")) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}: ${url}`);

  const tmp = `${target}.tmp-${process.pid}`;
  const out = createWriteStream(tmp);
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        if (!out.write(value)) {
          await new Promise((r, j) => {
            const onDrain = () => { out.off("error", onErr); r(); };
            const onErr = (e) => { out.off("drain", onDrain); j(e); };
            out.once("drain", onDrain);
            out.once("error", onErr);
          });
        }
      }
    }
    await new Promise((r, j) => { out.once("error", j); out.end(r); });
  } catch (err) {
    out.destroy();
    rmSync(tmp, { force: true });
    throw err;
  }

  if (expectedSha256) {
    const actual = await computeSha256(tmp);
    if (actual !== expectedSha256.toLowerCase()) {
      rmSync(tmp, { force: true });
      throw new Error(`${fileName} SHA256 校验失败：期望 ${expectedSha256}，实际 ${actual}`);
    }
  }
  rmSync(target, { force: true });
  renameSync(tmp, target);
  return target;
}

async function resolvePythonAsset(pySpec) {
  if (pySpec.url) {
    return {
      version: pySpec.version || "3.12",
      url: pySpec.url,
      fileName: pySpec.url.split("/").pop(),
      sha256: pySpec.sha256
    };
  }
  const apiUrl = pySpec.tag && pySpec.tag !== "latest"
    ? `https://api.github.com/repos/${pySpec.githubRepo}/releases/tags/${pySpec.tag}`
    : `https://api.github.com/repos/${pySpec.githubRepo}/releases/latest`;
  const release = await fetchJson(apiUrl);
  const pattern = new RegExp(pySpec.assetPattern, "u");
  const asset = (release.assets || []).find((a) => pattern.test(a.name));
  if (!asset) throw new Error(`在 ${apiUrl} 中未找到匹配 ${pySpec.assetPattern} 的 Python 构建包`);
  const shaAsset = (release.assets || []).find((a) => a.name === `${asset.name}.sha256`);
  let sha256 = "";
  if (shaAsset) {
    const text = (await fetchText(shaAsset.browser_download_url)).trim();
    sha256 = text.split(/\s+/u)[0] || "";
  }
  const verMatch = /^cpython-([0-9.]+)\+/u.exec(asset.name);
  return {
    version: verMatch ? verMatch[1] : "3.12",
    url: asset.browser_download_url,
    fileName: asset.name,
    sha256: sha256 || undefined
  };
}

function runChecked(file, args, options = {}) {
  console.log(`[exec] ${file} ${args.join(" ")}`);
  return execFileSync(file, args, { stdio: "inherit", windowsHide: true, ...options });
}

function listArchiveSymlinks(tar, archivePath) {
  const opts = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true };
  const plainLines = execFileSync(tar, ["-tf", archivePath], opts)
    .split(/\r?\n/u)
    .map((line) => line.replace(/\r$/u, ""))
    .filter((line) => line.length > 0);
  const verboseLines = execFileSync(tar, ["-tvf", archivePath], opts)
    .split(/\r?\n/u)
    .map((line) => line.replace(/\r$/u, ""))
    .filter((line) => line.length > 0);

  const symlinks = [];
  const seen = new Set();
  const push = (entry) => {
    if (!entry || seen.has(entry)) return;
    seen.add(entry);
    symlinks.push(entry);
  };

  if (plainLines.length === verboseLines.length) {
    for (let i = 0; i < plainLines.length; i += 1) {
      if (verboseLines[i].startsWith("l")) push(plainLines[i]);
    }
    return symlinks;
  }

  const sorted = [...plainLines].sort((a, b) => b.length - a.length);
  for (const line of verboseLines) {
    if (!line.startsWith("l")) continue;
    const arrowIdx = line.indexOf(" -> ");
    const head = arrowIdx >= 0 ? line.slice(0, arrowIdx) : line;
    const matched = sorted.find((entry) => head.endsWith(` ${entry}`));
    if (matched) push(matched);
  }
  return symlinks;
}

function buildBsdtarExcludePatterns(entries) {
  const patterns = [];
  const seen = new Set();
  const add = (raw) => {
    const normalized = raw.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (!normalized) return;
    const escaped = normalized.replace(/([*?[])/gu, "[$1]");
    const anchored = `^${escaped}$`;
    if (!seen.has(anchored)) {
      seen.add(anchored);
      patterns.push(anchored);
    }
  };
  for (const entry of entries) {
    const normalized = entry.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (!normalized) continue;
    add(normalized);
    if (normalized.startsWith("./")) add(normalized.slice(2));
  }
  return patterns;
}

function extractArchiveWithoutSymlinks(tar, archivePath, destDir) {
  const symlinks = listArchiveSymlinks(tar, archivePath);
  if (symlinks.length === 0) {
    runChecked(tar, ["-xf", archivePath, "-C", destDir]);
    return;
  }
  console.log(`[extract] 跳过 ${symlinks.length} 个符号链接条目（确保非管理员 Windows 可解压）: ${symlinks.join(", ")}`);
  const excludeFile = `${destDir}.exclude.txt`;
  const patterns = buildBsdtarExcludePatterns(symlinks);
  writeFileSync(excludeFile, `${patterns.join("\n")}\n`, "utf8");
  try {
    runChecked(tar, ["-xf", archivePath, "-C", destDir, "-X", excludeFile]);
  } finally {
    rmSync(excludeFile, { force: true });
  }
}

function isStrictlyInside(parentDir, candidatePath) {
  const root = resolve(parentDir);
  const target = resolve(candidatePath);
  const rel = relative(root, target);
  if (!rel) return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function sanitizeStagingSymlinks(stageDir) {
  let removed = 0;
  let materialized = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        const rawTarget = readlinkSync(full);
        const resolvedTarget = resolve(dirname(full), rawTarget);
        rmSync(full, { force: true });
        if (isStrictlyInside(stageDir, resolvedTarget) && existsSync(resolvedTarget)) {
          cpSync(resolvedTarget, full, { recursive: true, dereference: true });
          materialized += 1;
          console.log(`[sanitize] 实体化符号链接：${relative(stageDir, full)} -> ${rawTarget}`);
        } else {
          removed += 1;
          console.log(`[sanitize] 移除虚拟/外部符号链接：${relative(stageDir, full)} -> ${rawTarget}`);
        }
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(stageDir);
  console.log(`[sanitize] 符号链接清理完成（移除 ${removed} 个，实体化 ${materialized} 个）`);
}

function fixPortablePywin32(pythonDir) {
  const sitePackages = join(pythonDir, "Lib", "site-packages");
  const dllDir = join(sitePackages, "pywin32_system32");
  if (existsSync(dllDir)) {
    for (const file of readdirSync(dllDir)) {
      if (file.toLowerCase().endsWith(".dll")) {
        copyFileSync(join(dllDir, file), join(pythonDir, file));
      }
    }
  }
  const siteCustomize = join(sitePackages, "sitecustomize.py");
  const snippet = [
    "# ChatAnyTime portable runtime: ensure pywin32 DLLs resolve without registry postinstall.",
    "import os, pathlib",
    "_root = pathlib.Path(__file__).resolve().parent",
    "_dll_dir = _root / 'pywin32_system32'",
    "if hasattr(os, 'add_dll_directory') and _dll_dir.is_dir():",
    "    os.add_dll_directory(str(_dll_dir))",
    ""
  ].join("\n");
  writeFileSync(siteCustomize, snippet, "utf8");
}

function pruneGitForRuntimePack(gitDir) {
  // 裁剪 GUI / 文档 / Vim / Tcl-Tk 等非命令行重资产（约瘦身 70+ MB），保留完整 bin/bash.exe、cmd/git.exe、POSIX 核心工具与 SSL 证书。
  const removableRelPaths = [
    "git-bash.exe",
    "git-cmd.exe",
    "ReleaseNotes.html",
    "mingw64/share/doc",
    "mingw64/share/git-gui",
    "mingw64/share/gitk",
    "mingw64/share/gitweb",
    "usr/share/doc",
    "usr/share/man",
    "usr/share/info",
    "usr/share/vim",
    "usr/bin/vim.exe",
    "usr/bin/vimdiff",
    "usr/bin/ex",
    "usr/bin/rview",
    "usr/bin/rvim",
    "usr/bin/view"
  ];
  for (const rel of removableRelPaths) {
    rmSync(join(gitDir, rel), { recursive: true, force: true });
  }
  // 裁剪 Tcl/Tk 运行库（仅 gitk/git-gui 用到）
  for (const dirRel of ["mingw64/share", "mingw64/lib", "mingw64/bin"]) {
    const absDir = join(gitDir, dirRel);
    if (!existsSync(absDir)) continue;
    for (const name of readdirSync(absDir)) {
      if (/^(?:tcl|tk|wish)/iu.test(name)) {
        rmSync(join(absDir, name), { recursive: true, force: true });
      }
    }
  }
}

function resolveGitBashRelative(gitDir) {
  for (const rel of ["git/bin/bash.exe", "git/usr/bin/bash.exe"]) {
    const inner = rel.slice("git/".length);
    if (existsSync(join(gitDir, inner))) return rel;
  }
  throw new Error(`解压 Git 后在 ${gitDir} 中找不到 bin/bash.exe 或 usr/bin/bash.exe`);
}

function runSmokeTests(stageDir, selectedComponents, gitBashRel) {
  console.log(`[smoke] 在剥离系统开发工具后的纯净 PATH 下验证：${selectedComponents.join(" / ")}…`);
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const pathEntries = [];
  if (selectedComponents.includes("git")) {
    pathEntries.push(join(stageDir, "git", "cmd"), join(stageDir, "git", "bin"));
  }
  if (selectedComponents.includes("python")) {
    pathEntries.push(join(stageDir, "python"), join(stageDir, "python", "Scripts"));
  }
  if (selectedComponents.includes("node")) {
    pathEntries.push(join(stageDir, "node"));
  }
  pathEntries.push(join(sysRoot, "System32"), sysRoot);
  const env = {
    SystemRoot: sysRoot,
    TEMP: process.env.TEMP || process.env.TMP || join(sysRoot, "Temp"),
    TMP: process.env.TMP || process.env.TEMP || join(sysRoot, "Temp"),
    USERPROFILE: process.env.USERPROFILE || "",
    PATH: pathEntries.join(";")
  };

  if (selectedComponents.includes("git")) {
    const bashExe = join(stageDir, gitBashRel);
    runChecked(bashExe, ["-c", "ls >/dev/null && git --version"], { env });
    // 同步验证 Pi SDK 在 Windows Git Bash 上使用的环境变量命令通道（PI_BASH_COMMAND）
    runChecked(
      bashExe,
      ["-c", ': "${PI_BASH_COMMAND?missing}"; eval -- "unset PI_BASH_COMMAND; $PI_BASH_COMMAND"'],
      { env: { ...env, PI_BASH_COMMAND: "echo pi-bash-env-ok && git --version" } }
    );
    // 验证剥离 /dev/* 与 /etc/mtab 符号链接后，MSYS2 虚拟 /dev/stdin 与进程替换 <(...) 仍正常工作
    runChecked(
      bashExe,
      ["-c", "echo stdin-ok | cat /dev/stdin && cat <(echo procsub-ok)"],
      { env }
    );
  }
  if (selectedComponents.includes("python")) {
    const pyExe = join(stageDir, "python", "python.exe");
    runChecked(pyExe, ["--version"], { env });
    runChecked(pyExe, ["-X", "utf8", "-c", "import win32gui, PIL, uiautomation, venv, ssl, sqlite3; print('cu-smoke-ok')"], { env });
  }
  if (selectedComponents.includes("node")) {
    const nodeExe = join(stageDir, "node", "node.exe");
    const npmCmd = join(stageDir, "node", "npm.cmd");
    runChecked(nodeExe, ["-e", "console.log('node-smoke-ok', process.version)"], { env });
    runChecked(process.env.ComSpec || "cmd.exe", ["/c", npmCmd, "-v"], { env });
  }
}

async function uploadPackageToPkgStore(baseUrl, pkg) {
  const bytes = readFileSync(pkg.zipPath);
  const res = await fetch(`${baseUrl}/api/upload`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "X-File-Name": encodeURIComponent(pkg.fileName),
      "X-File-Category": encodeURIComponent("运行环境"),
      "X-File-App": encodeURIComponent(pkg.appName),
      "X-File-Version": encodeURIComponent(pkg.version),
      "X-File-Note": encodeURIComponent(pkg.note)
    },
    body: bytes
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`上传 ${pkg.fileName} 到 PkgStore 失败 HTTP ${res.status}: ${text}`);
  console.log(`[upload] 已上传 ${pkg.appName} (${pkg.fileName})：${text}`);
}

async function packAndVerifyZip({ tar, stageDir, zipPath, entries, manifest }) {
  writeFileSync(join(stageDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  rmSync(zipPath, { force: true });
  runChecked(tar, ["-a", "-cf", zipPath, "-C", stageDir, "manifest.json", ...entries]);

  const packedSymlinks = listArchiveSymlinks(tar, zipPath);
  if (packedSymlinks.length > 0) {
    rmSync(zipPath, { force: true });
    throw new Error(`打包产物 ${zipPath} 中仍包含符号链接（会导致非管理员 Windows 解压失败）：${packedSymlinks.join(", ")}`);
  }
  const size = statSync(zipPath).size;
  const sha256 = await computeSha256(zipPath);
  console.log(`[pack] ${zipPath} (${(size / (1024 * 1024)).toFixed(2)} MB, sha256=${sha256.slice(0, 12)}…, 0 symlinks)`);
  return { size, sha256 };
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("当前运行时扩展包构建脚本面向 Windows x64，请在 Windows 环境或 GitHub Actions windows-latest 运行");
  }
  const args = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
  const packVersion = args.version || lock.packVersion;
  const selected = args.only;

  const tar = tarExecutable();
  const stageDir = join(DIST_DIR, `runtime-pack-stage-${packVersion}`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const componentSpecs = {};
  const componentVersions = {};
  let gitBashRel = "";

  // 1. Git for Windows（按需构建）
  if (selected.includes("git")) {
    const gitZip = await downloadCached(lock.git.url, lock.git.url.split("/").pop(), lock.git.sha256);
    const gitDir = join(stageDir, "git");
    mkdirSync(gitDir, { recursive: true });
    extractArchiveWithoutSymlinks(tar, gitZip, gitDir);
    pruneGitForRuntimePack(gitDir);
    gitBashRel = resolveGitBashRelative(gitDir);
    componentSpecs.git = {
      version: lock.git.version,
      pathEntries: ["git/cmd", "git/bin"],
      bash: gitBashRel
    };
    componentVersions.git = lock.git.version;
  }

  // 2. Python 3.12 + 电脑控制依赖（按需构建）
  if (selected.includes("python")) {
    const pyAsset = await resolvePythonAsset(lock.python);
    const pyTarGz = await downloadCached(pyAsset.url, pyAsset.fileName, pyAsset.sha256);
    extractArchiveWithoutSymlinks(tar, pyTarGz, stageDir);
    const pyDir = join(stageDir, "python");
    const pyExe = join(pyDir, "python.exe");
    if (!existsSync(pyExe)) throw new Error(`解压 Python 后找不到 ${pyExe}`);
    if (Array.isArray(lock.python.pipPackages) && lock.python.pipPackages.length > 0) {
      runChecked(pyExe, [
        "-m", "pip", "install",
        "--no-cache-dir",
        "--no-warn-script-location",
        ...lock.python.pipPackages
      ]);
      fixPortablePywin32(pyDir);
    }
    componentSpecs.python = {
      version: pyAsset.version,
      pathEntries: ["python", "python/Scripts"],
      executable: "python/python.exe",
      computerUseReady: true
    };
    componentVersions.python = pyAsset.version;
  }

  // 3. Node 22 LTS（按需构建）
  if (selected.includes("node")) {
    const nodeZip = await downloadCached(lock.node.url, lock.node.url.split("/").pop(), lock.node.sha256);
    const nodeExtractDir = join(stageDir, "node-extract");
    mkdirSync(nodeExtractDir, { recursive: true });
    extractArchiveWithoutSymlinks(tar, nodeZip, nodeExtractDir);
    const nodeInner = readdirSync(nodeExtractDir)[0];
    if (!nodeInner) throw new Error("解压 Node 压缩包为空");
    renameSync(join(nodeExtractDir, nodeInner), join(stageDir, "node"));
    rmSync(nodeExtractDir, { recursive: true, force: true });
    componentSpecs.node = {
      version: lock.node.version,
      pathEntries: ["node"],
      executable: "node/node.exe"
    };
    componentVersions.node = lock.node.version;
  }

  // 4. 兜底清理暂存目录内任何残留符号链接，确保非管理员 Windows 均可无错解压
  sanitizeStagingSymlinks(stageDir);

  // 5. 纯净 PATH 实测冒烟验证
  if (!args.skipSmoke) {
    runSmokeTests(stageDir, selected, gitBashRel);
  }

  // 6. 分别打包各单组件独立子包（以及可选的三合一离线整包）
  mkdirSync(DIST_DIR, { recursive: true });
  const builtAt = new Date().toISOString();
  const packagesMeta = {};
  const uploadList = [];

  const COMP_APP_NAMES = {
    git: "ChatAnyTime-Runtime-Git",
    python: "ChatAnyTime-Runtime-Python",
    node: "ChatAnyTime-Runtime-Node"
  };
  const COMP_NOTES = {
    git: () => `裁剪版 Git ${componentVersions.git}（含完整 Bash / POSIX 工具与 SSL 证书）`,
    python: () => `Python ${componentVersions.python}（预装 pywin32 / Pillow / uiautomation 电脑控制依赖）`,
    node: () => `Node.js ${componentVersions.node} LTS（含 npm / npx）`
  };

  for (const comp of selected) {
    const fileName = `chatanytime-runtime-${comp}-win-x64-${packVersion}.zip`;
    const zipPath = join(DIST_DIR, fileName);
    const manifest = {
      schemaVersion: 1,
      packVersion,
      platform: "win32",
      arch: "x64",
      builtAt,
      components: { [comp]: componentSpecs[comp] }
    };
    const { size, sha256 } = await packAndVerifyZip({
      tar,
      stageDir,
      zipPath,
      entries: [comp],
      manifest
    });
    const entry = {
      component: comp,
      appName: COMP_APP_NAMES[comp],
      version: packVersion,
      componentVersion: componentVersions[comp],
      fileName,
      size,
      sha256,
      note: COMP_NOTES[comp]()
    };
    packagesMeta[comp] = entry;
    uploadList.push({ ...entry, zipPath });
  }

  let fullPackageMeta;
  if (args.withFull && selected.length === ALL_COMPONENTS.length) {
    const fileName = `chatanytime-runtime-win-x64-${packVersion}.zip`;
    const zipPath = join(DIST_DIR, fileName);
    const fullManifest = {
      schemaVersion: 1,
      packVersion,
      platform: "win32",
      arch: "x64",
      builtAt,
      components: componentSpecs
    };
    const { size, sha256 } = await packAndVerifyZip({
      tar,
      stageDir,
      zipPath,
      entries: [...ALL_COMPONENTS],
      manifest: fullManifest
    });
    fullPackageMeta = {
      appName: "ChatAnyTime-Runtime",
      version: packVersion,
      fileName,
      size,
      sha256,
      note: `完整离线三合一运行环境：Git ${componentVersions.git} + Python ${componentVersions.python} (含 pywin32/Pillow/UIA) + Node ${componentVersions.node}`
    };
    packagesMeta.full = fullPackageMeta;
    uploadList.push({ ...fullPackageMeta, zipPath });
  }

  const meta = {
    version: packVersion,
    platform: "win32",
    arch: "x64",
    builtAt,
    components: componentVersions,
    ...(fullPackageMeta ? { fileName: fullPackageMeta.fileName, size: fullPackageMeta.size, sha256: fullPackageMeta.sha256 } : {}),
    packages: packagesMeta
  };
  writeFileSync(join(DIST_DIR, "runtime-pack-meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  rmSync(stageDir, { recursive: true, force: true });

  console.log(`\n[done] 共构建 ${uploadList.length} 个运行时扩展包（v${packVersion}）：`);
  for (const pkg of uploadList) {
    console.log(`       - ${pkg.fileName}  ${(pkg.size / (1024 * 1024)).toFixed(2)} MB  app=${pkg.appName}`);
  }

  if (args.upload) {
    for (const pkg of uploadList) {
      await uploadPackageToPkgStore(args.upload, pkg);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
