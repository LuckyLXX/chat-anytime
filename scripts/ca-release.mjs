#!/usr/bin/env node
/**
 * ChatAnyTime（PiDesktop）确定性发版脚手架（零外部依赖，纯 Node ESM）。
 *
 * 子命令：
 *   node scripts/ca-release.mjs bump <X.Y.Z>
 *   node scripts/ca-release.mjs gate [--integration]
 *   node scripts/ca-release.mjs download <X.Y.Z> [--proxy <url>] [--watch-run <runId>]
 *   node scripts/ca-release.mjs install <X.Y.Z> [--dir D:\ChatAnyTime]
 *
 * 说明：本脚本导出纯函数供单元测试直接导入；直接执行时才运行 CLI main()。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/u;

export function compareSemver(a, b) {
  const ma = SEMVER_RE.exec(String(a).trim());
  const mb = SEMVER_RE.exec(String(b).trim());
  if (!ma || !mb) throw new Error(`无效版本号（需为 X.Y.Z）：${a} / ${b}`);
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceExact(content, pattern, replacement, expectedCount, label) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const matches = content.match(re) ?? [];
  if (matches.length !== expectedCount) {
    throw new Error(`${label} 版本号锚点命中数不符：期望 ${expectedCount}，实际 ${matches.length}`);
  }
  return content.replace(re, replacement);
}

/**
 * 同步更新仓库 6 处版本号文件，并校验每处精确命中数（防锚点漂移）。
 * 返回 `{ oldVersion, newVersion, files }`。
 */
export function bumpVersionFiles(root, newVersion) {
  const target = String(newVersion ?? "").trim();
  if (!SEMVER_RE.test(target)) {
    throw new Error(`目标版本号无效（需为 X.Y.Z，不含 v 前缀）：${target}`);
  }

  const pkgPath = join(root, "package.json");
  const pkgRaw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(pkgRaw);
  const oldVersion = String(pkg.version ?? "").trim();
  if (!SEMVER_RE.test(oldVersion)) {
    throw new Error(`package.json 当前版本号无效：${oldVersion}`);
  }
  if (compareSemver(target, oldVersion) <= 0) {
    throw new Error(`目标版本 ${target} 必须严格大于当前版本 ${oldVersion}`);
  }

  const oldEsc = escapeRegExp(oldVersion);
  const lockPath = join(root, "package-lock.json");
  const coverPath = join(root, "resources", "gallery", "chatanytime-docs", "cover.svg");
  const docsDataPath = join(root, "resources", "gallery", "chatanytime-docs", "docs-data.js");
  const indexPath = join(root, "resources", "gallery", "chatanytime-docs", "index.html");
  const manifestPath = join(root, "resources", "gallery", "manifest.json");

  const nextPkg = replaceExact(
    pkgRaw,
    new RegExp(`("version"\\s*:\\s*")${oldEsc}(")`),
    `$1${target}$2`,
    1,
    "package.json"
  );

  // package-lock.json 只更新顶层与 packages[""] 两处，避免误改第三方依赖版本号
  const lockRaw = readFileSync(lockPath, "utf8");
  const lockLines = lockRaw.split(/\r?\n/u);
  const eolLock = lockRaw.includes("\r\n") ? "\r\n" : "\n";
  let lockHits = 0;
  for (let i = 0; i < Math.min(lockLines.length, 20); i += 1) {
    if (new RegExp(`^\\s{2,6}"version":\\s*"${oldEsc}",$`).test(lockLines[i])) {
      lockLines[i] = lockLines[i].replace(`"${oldVersion}"`, `"${target}"`);
      lockHits += 1;
    }
  }
  if (lockHits !== 2) {
    throw new Error(`package-lock.json 前 20 行版本号锚点命中数不符：期望 2，实际 ${lockHits}`);
  }
  const nextLock = lockLines.join(eolLock);

  const coverRaw = readFileSync(coverPath, "utf8");
  const nextCover = replaceExact(
    coverRaw,
    new RegExp(`DOCS · v${oldEsc}`),
    `DOCS · v${target}`,
    1,
    "cover.svg"
  );

  const docsDataRaw = readFileSync(docsDataPath, "utf8");
  let nextDocsData = replaceExact(
    docsDataRaw,
    new RegExp(`（v${oldEsc}，`),
    `（v${target}，`,
    1,
    "docs-data.js (header)"
  );
  nextDocsData = replaceExact(
    nextDocsData,
    new RegExp(`(version:\\s*")${oldEsc}(")`),
    `$1${target}$2`,
    1,
    "docs-data.js (version)"
  );
  nextDocsData = replaceExact(
    nextDocsData,
    new RegExp(`· v${oldEsc} 官方使用手册`),
    `· v${target} 官方使用手册`,
    1,
    "docs-data.js (eyebrow)"
  );
  nextDocsData = replaceExact(
    nextDocsData,
    new RegExp(`<span>v${oldEsc}</span>`),
    `<span>v${target}</span>`,
    1,
    "docs-data.js (mockup)"
  );

  const indexRaw = readFileSync(indexPath, "utf8");
  let nextIndex = replaceExact(
    indexRaw,
    new RegExp(`(class="version-pill"[^>]*>)v${oldEsc}(</span>)`),
    `$1v${target}$2`,
    1,
    "index.html (version-pill)"
  );
  nextIndex = replaceExact(
    nextIndex,
    new RegExp(`对应桌面端 v${oldEsc}`),
    `对应桌面端 v${target}`,
    1,
    "index.html (footer)"
  );

  const manifestRaw = readFileSync(manifestPath, "utf8");
  const nextManifest = replaceExact(
    manifestRaw,
    new RegExp(`（v${oldEsc}）：`),
    `（v${target}）：`,
    1,
    "manifest.json"
  );

  // 全部校验通过后再统一落盘
  writeFileSync(pkgPath, nextPkg, "utf8");
  writeFileSync(lockPath, nextLock, "utf8");
  writeFileSync(coverPath, nextCover, "utf8");
  writeFileSync(docsDataPath, nextDocsData, "utf8");
  writeFileSync(indexPath, nextIndex, "utf8");
  writeFileSync(manifestPath, nextManifest, "utf8");

  return {
    oldVersion,
    newVersion: target,
    files: [
      "package.json",
      "package-lock.json",
      "resources/gallery/chatanytime-docs/cover.svg",
      "resources/gallery/chatanytime-docs/docs-data.js",
      "resources/gallery/chatanytime-docs/index.html",
      "resources/gallery/manifest.json"
    ]
  };
}

/** 解析 electron-builder 生成的 latest.yml（提取 version / size / sha512）。 */
export function parseLatestYml(content) {
  const text = String(content ?? "");
  const versionMatch = /^version:\s*['"]?([^\s'"]+)['"]?/mu.exec(text);
  const sizeMatch = /^\s*size:\s*(\d+)\s*$/mu.exec(text);
  const shaMatch = /^\s*sha512:\s*['"]?([^\s'"]+)['"]?\s*$/mu.exec(text);
  if (!versionMatch || !sizeMatch || !shaMatch) {
    throw new Error("latest.yml 缺少必要字段（version / size / sha512）");
  }
  return {
    version: versionMatch[1].trim(),
    size: Number(sizeMatch[1]),
    sha512: shaMatch[1].trim()
  };
}

/** 流式计算文件的字节数与 SHA-512（Base64），并严格比对期望值。 */
export async function verifyArtifactSha512(filePath, expectedSize, expectedSha512) {
  const info = statSync(filePath);
  if (info.size !== expectedSize) {
    return { ok: false, actualSize: info.size, expectedSize, reason: `字节数不匹配（实际 ${info.size}，期望 ${expectedSize}）` };
  }
  const actualSha512 = await new Promise((res, rej) => {
    const hash = createHash("sha512");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => res(hash.digest("base64")));
    stream.on("error", rej);
  });
  if (actualSha512 !== expectedSha512) {
    return { ok: false, actualSize: info.size, expectedSize, actualSha512, expectedSha512, reason: "SHA-512 校验不匹配" };
  }
  return { ok: true, actualSize: info.size, actualSha512 };
}

/**
 * 对 `.pidesktop/downloads/` 下的 `.new` 产物做三口径硬校验（version / size / sha512），
 * 校验全部通过后原子 rename 覆盖正式文件；任一项失败则删除 `.new` 并抛错，绝不污染既有好包。
 */
export async function atomicPromoteDownloads(downloadsDir, version) {
  const targetVer = String(version ?? "").trim();
  const ymlNew = join(downloadsDir, `latest-${targetVer}.yml.new`);
  const exeNew = join(downloadsDir, `ChatAnyTime.Setup.${targetVer}.exe.new`);
  const ymlFinal = join(downloadsDir, `latest-${targetVer}.yml`);
  const exeFinal = join(downloadsDir, `ChatAnyTime.Setup.${targetVer}.exe`);

  const cleanupNew = () => {
    for (const file of [ymlNew, exeNew]) {
      try { if (existsSync(file)) rmSync(file, { force: true }); } catch { /* ignore */ }
    }
  };

  try {
    if (!existsSync(ymlNew)) throw new Error(`缺少临时清单文件：${ymlNew}`);
    if (!existsSync(exeNew)) throw new Error(`缺少临时安装包：${exeNew}`);
    const meta = parseLatestYml(readFileSync(ymlNew, "utf8"));
    if (meta.version !== targetVer) {
      throw new Error(`latest.yml 版本不匹配（实际 ${meta.version}，期望 ${targetVer}）`);
    }
    const verified = await verifyArtifactSha512(exeNew, meta.size, meta.sha512);
    if (!verified.ok) {
      throw new Error(`安装包校验失败：${verified.reason}`);
    }
    renameSync(ymlNew, ymlFinal);
    renameSync(exeNew, exeFinal);
    return { version: meta.version, size: verified.actualSize, sha512: verified.actualSha512, ymlFinal, exeFinal };
  } catch (error) {
    cleanupNew();
    throw error;
  }
}

function runStep(cmd, args, options = {}) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options
  });
  if (res.status !== 0) {
    throw new Error(`命令执行失败（exit=${res.status ?? "null"}）：${cmd} ${args.join(" ")}`);
  }
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function main() {
  const [, , subcommand, ...rest] = process.argv;
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  switch (subcommand) {
    case "bump": {
      const version = rest[0];
      if (!version) throw new Error("用法：node scripts/ca-release.mjs bump <X.Y.Z>");
      const result = bumpVersionFiles(repoRoot, version);
      console.log(`已同步更新版本号 ${result.oldVersion} → ${result.newVersion}（${result.files.length} 个文件）：`);
      for (const file of result.files) console.log(`  - ${file}`);
      break;
    }
    case "gate": {
      const includeIntegration = rest.includes("--integration");
      runStep("node", [".github/scripts/verify-package.cjs", "--preinstall"], { cwd: repoRoot });
      runStep("npm", ["test"], { cwd: repoRoot });
      if (includeIntegration) {
        runStep("npm", ["run", "test:integration"], { cwd: repoRoot });
      }
      runStep("npm", ["run", "build"], { cwd: repoRoot });
      console.log("\n发版前门禁全部通过 ✓");
      break;
    }
    case "download": {
      const version = rest[0];
      if (!version || !SEMVER_RE.test(version)) {
        throw new Error("用法：node scripts/ca-release.mjs download <X.Y.Z> [--proxy <url>] [--watch-run <runId>]");
      }
      const watchRun = parseFlag(rest, "--watch-run");
      const proxy = parseFlag(rest, "--proxy") || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
      if (watchRun) {
        runStep("gh", ["run", "watch", watchRun, "--exit-status"], { cwd: repoRoot });
      }
      const viewRes = spawnSync("gh", ["release", "view", `v${version}`, "--json", "assets"], {
        cwd: repoRoot,
        encoding: "utf8",
        shell: process.platform === "win32"
      });
      if (viewRes.status !== 0) {
        throw new Error(`查询 Release v${version} 失败：${viewRes.stderr || viewRes.stdout}`);
      }
      const releaseData = JSON.parse(viewRes.stdout);
      const assets = Array.isArray(releaseData.assets) ? releaseData.assets : [];
      const exeName = `ChatAnyTime.Setup.${version}.exe`;
      const ymlAsset = assets.find((a) => a.name === "latest.yml");
      const exeAsset = assets.find((a) => a.name === exeName);
      if (!ymlAsset?.url || !exeAsset?.url) {
        throw new Error(`Release v${version} 缺少预期资产（latest.yml / ${exeName}）`);
      }

      const downloadsDir = join(repoRoot, ".pidesktop", "downloads");
      mkdirSync(downloadsDir, { recursive: true });
      const ymlNew = join(downloadsDir, `latest-${version}.yml.new`);
      const exeNew = join(downloadsDir, `${exeName}.new`);
      const proxyArgs = proxy ? ["--proxy", proxy] : [];
      runStep("curl", ["-fSL", "-C", "-", "--retry", "3", ...proxyArgs, "-o", ymlNew, ymlAsset.url], { cwd: repoRoot });
      runStep("curl", ["-fSL", "-C", "-", "--retry", "3", ...proxyArgs, "-o", exeNew, exeAsset.url], { cwd: repoRoot });
      const promoted = await atomicPromoteDownloads(downloadsDir, version);
      console.log(`\n下载并校验成功 ✓\n  - ${promoted.exeFinal} (${promoted.size} bytes)\n  - ${promoted.ymlFinal}\n  - sha512: ${promoted.sha512}`);
      break;
    }
    case "install": {
      const version = rest[0];
      if (!version || !SEMVER_RE.test(version)) {
        throw new Error("用法：node scripts/ca-release.mjs install <X.Y.Z> [--dir D:\\ChatAnyTime]");
      }
      const installDir = parseFlag(rest, "--dir") || "D:\\ChatAnyTime";
      const exePath = join(repoRoot, ".pidesktop", "downloads", `ChatAnyTime.Setup.${version}.exe`);
      if (!existsSync(exePath)) {
        throw new Error(`未找到已校验安装包：${exePath}（请先运行 download 子命令）`);
      }
      console.log(`准备静默覆盖安装 ${exePath} → ${installDir}`);
      runStep(exePath, ["/S", `/D=${installDir}`], { cwd: repoRoot, shell: false });
      console.log(`静默安装已完成 ✓（请确认目标目录版本已更新为 ${version}）`);
      break;
    }
    default:
      throw new Error("用法：node scripts/ca-release.mjs <bump|gate|download|install> ...");
  }
}

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  const selfPath = resolve(fileURLToPath(import.meta.url));
  const entryPath = resolve(process.argv[1]);
  return process.platform === "win32"
    ? selfPath.toLowerCase() === entryPath.toLowerCase()
    : selfPath === entryPath;
})();

if (isDirectExecution) {
  main().catch((error) => {
    console.error(`[ca-release] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
