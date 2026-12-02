import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, copyFile, mkdir, mkdtemp, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { OfficePdfConvertResult, OfficePdfEngine } from "../shared/protocol.js";
import { officePdfPreviewUrl } from "../shared/protocol.js";

const CONVERTIBLE_WORD = new Set([".doc", ".docx"]);
const CONVERTIBLE_PPT = new Set([".ppt", ".pptx"]);

type OfficeDocFamily = "word" | "ppt";

export interface DetectedOfficeEngine {
  engine: OfficePdfEngine;
  /** LibreOffice 模式下指向 soffice 可执行文件；COM 模式下指向 ProgID（如 KWPS.Application）。 */
  target: string;
}

export interface OfficePdfConverterOptions {
  cacheDir: string;
  platform?: NodeJS.Platform;
  maxCacheBytes?: number;
  convertTimeoutMs?: number;
  detectEngine?: (family: OfficeDocFamily) => Promise<DetectedOfficeEngine | undefined>;
  runConversion?: (detected: DetectedOfficeEngine, family: OfficeDocFamily, inputPath: string, outputPdfPath: string, timeoutMs: number) => Promise<void>;
}

const DEFAULT_MAX_CACHE_BYTES = 100 * 1024 * 1024;
const DEFAULT_CONVERT_TIMEOUT_MS = 30_000;
const NO_ENGINE_COOLDOWN_MS = 60_000;

function docFamilyForPath(filePath: string): OfficeDocFamily | undefined {
  const ext = extname(filePath).toLowerCase();
  if (CONVERTIBLE_WORD.has(ext)) return "word";
  if (CONVERTIBLE_PPT.has(ext)) return "ppt";
  return undefined;
}

/** 计算转换缓存键：由真实路径、修改时间、字节数和引擎共同决定，源文件变动立即失效。 */
export function officePdfCacheKey(absolutePath: string, mtimeMs: number, size: number, engine: OfficePdfEngine): string {
  return createHash("sha256")
    .update(`${absolutePath}\0${Math.trunc(mtimeMs)}\0${size}\0${engine}`)
    .digest("hex")
    .slice(0, 32);
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function execFilePromise(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          const message = (stderr?.trim() || error.message || "执行失败");
          const wrapped = new Error(message) as Error & { killed?: boolean; code?: string | number };
          wrapped.killed = error.killed;
          wrapped.code = error.code ?? undefined;
          rejectPromise(wrapped);
          return;
        }
        resolvePromise({ stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
  });
}

async function findLibreOfficeExecutable(platform: NodeJS.Platform): Promise<string | undefined> {
  const candidates: string[] = [];
  if (platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    candidates.push(
      join(pf, "LibreOffice", "program", "soffice.exe"),
      join(pf86, "LibreOffice", "program", "soffice.exe")
    );
  } else if (platform === "darwin") {
    candidates.push("/Applications/LibreOffice.app/Contents/MacOS/soffice");
  } else {
    candidates.push("/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice");
  }
  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate;
  }
  const pathCmd = platform === "win32" ? "where.exe" : "which";
  const binary = platform === "win32" ? "soffice.exe" : "soffice";
  try {
    const { stdout } = await execFilePromise(pathCmd, [binary], 3_000);
    const first = stdout.split(/\r?\n/u).map((line) => line.trim()).find(Boolean);
    if (first && await fileExists(first)) return first;
  } catch {
    // PATH 未安装 LibreOffice。
  }
  return undefined;
}

async function hasWindowsComProgId(progId: string): Promise<boolean> {
  try {
    await execFilePromise("reg.exe", ["query", `HKCR\\${progId}\\CLSID`], 3_000);
    return true;
  } catch {
    return false;
  }
}

async function defaultDetectEngine(family: OfficeDocFamily, platform: NodeJS.Platform): Promise<DetectedOfficeEngine | undefined> {
  // 1. 优先 LibreOffice（无弹窗、跨平台、headless 稳定）。
  const soffice = await findLibreOfficeExecutable(platform);
  if (soffice) return { engine: "libreoffice", target: soffice };

  // 2. Windows 依次探测 MS Office 与 WPS 的 COM ProgID（注册表查询 < 20ms，不拉起应用）。
  if (platform === "win32") {
    const comCandidates: Array<{ engine: OfficePdfEngine; progId: string }> = family === "word"
      ? [
          { engine: "ms-office", progId: "Word.Application" },
          { engine: "wps", progId: "KWPS.Application" },
          { engine: "wps", progId: "WPS.Application" }
        ]
      : [
          { engine: "ms-office", progId: "PowerPoint.Application" },
          { engine: "wps", progId: "KWPP.Application" },
          { engine: "wps", progId: "WPP.Application" }
        ];
    for (const candidate of comCandidates) {
      if (await hasWindowsComProgId(candidate.progId)) {
        return { engine: candidate.engine, target: candidate.progId };
      }
    }
  }
  return undefined;
}

function buildWindowsComConvertScript(progId: string, family: OfficeDocFamily, inputPath: string, outputPdfPath: string): string {
  const encodedInput = Buffer.from(inputPath, "utf8").toString("base64");
  const encodedOutput = Buffer.from(outputPdfPath, "utf8").toString("base64");
  const encodedProgId = Buffer.from(progId, "utf8").toString("base64");
  if (family === "word") {
    return `$ErrorActionPreference = 'Stop'
$inputPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedInput}'))
$outputPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedOutput}'))
$progId = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedProgId}'))
$app = $null
$doc = $null
try {
  $app = New-Object -ComObject $progId
  try { $app.Visible = $false } catch {}
  try { $app.DisplayAlerts = 0 } catch {}
  $doc = $app.Documents.Open($inputPath, $false, $true, $false)
  # 17 = wdExportFormatPDF
  $doc.ExportAsFixedFormat($outputPath, 17)
} finally {
  if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
  if ($app -ne $null) { try { $app.Quit($false) } catch {} }
}
`;
  }
  return `$ErrorActionPreference = 'Stop'
$inputPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedInput}'))
$outputPath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedOutput}'))
$progId = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedProgId}'))
$app = $null
$pres = $null
try {
  $app = New-Object -ComObject $progId
  try { $app.DisplayAlerts = 1 } catch {}
  # Open(FileName, ReadOnly=msoTrue(-1), Untitled=msoFalse(0), WithWindow=msoFalse(0))
  $pres = $app.Presentations.Open($inputPath, -1, 0, 0)
  # 32 = ppSaveAsPDF
  $pres.SaveAs($outputPath, 32)
} finally {
  if ($pres -ne $null) { try { $pres.Close() } catch {} }
  if ($app -ne $null) { try { $app.Quit() } catch {} }
}
`;
}

async function defaultRunConversion(
  detected: DetectedOfficeEngine,
  family: OfficeDocFamily,
  inputPath: string,
  outputPdfPath: string,
  timeoutMs: number
): Promise<void> {
  if (detected.engine === "libreoffice") {
    const outDir = join(outputPdfPath, "..");
    // 独立的 UserInstallation 避免与用户桌面正在运行的 LibreOffice 抢 profile 锁。
    const profileDir = await mkdtemp(join(tmpdir(), "pidesktop-lo-profile-"));
    try {
      const profileUri = `file:///${profileDir.replaceAll("\\", "/")}`;
      await execFilePromise(
        detected.target,
        [`-env:UserInstallation=${profileUri}`, "--headless", "--norestore", "--nolockcheck", "--convert-to", "pdf", "--outdir", outDir, inputPath],
        timeoutMs
      );
      const expectedPdf = join(outDir, `${basename(inputPath, extname(inputPath))}.pdf`);
      if (expectedPdf !== outputPdfPath) {
        await rename(expectedPdf, outputPdfPath);
      }
    } finally {
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return;
  }
  const scriptDir = await mkdtemp(join(tmpdir(), "pidesktop-office-com-"));
  const scriptPath = join(scriptDir, "convert.ps1");
  try {
    await writeFile(scriptPath, buildWindowsComConvertScript(detected.target, family, inputPath, outputPdfPath), "utf8");
    await execFilePromise(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", scriptPath],
      timeoutMs
    );
  } finally {
    await rm(scriptDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function verifyValidPdf(pdfPath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const info = await stat(pdfPath);
    if (!info.isFile() || info.size < 8) return false;
    handle = await open(pdfPath, "r");
    const header = Buffer.alloc(5);
    const { bytesRead } = await handle.read(header, 0, 5, 0);
    return bytesRead === 5 && header.toString("ascii") === "%PDF-";
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export class OfficePdfConverter {
  private readonly cacheDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly maxCacheBytes: number;
  private readonly convertTimeoutMs: number;
  private readonly detectEngineFn: (family: OfficeDocFamily) => Promise<DetectedOfficeEngine | undefined>;
  private readonly runConversionFn: (detected: DetectedOfficeEngine, family: OfficeDocFamily, inputPath: string, outputPdfPath: string, timeoutMs: number) => Promise<void>;
  private readonly detectedCache = new Map<OfficeDocFamily, { detected: DetectedOfficeEngine | undefined; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<OfficePdfConvertResult>>();
  /** token → 缓存 PDF 绝对路径（仅主进程签发，供 pidesktop-file://office-pdf/<token>.pdf 只读查表）。 */
  private readonly tokens = new Map<string, string>();
  /** 缓存文件路径 → token（复用同一文件的稳定 URL）。 */
  private readonly pathTokens = new Map<string, string>();

  constructor(options: OfficePdfConverterOptions) {
    this.cacheDir = options.cacheDir;
    this.platform = options.platform ?? process.platform;
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.convertTimeoutMs = options.convertTimeoutMs ?? DEFAULT_CONVERT_TIMEOUT_MS;
    this.detectEngineFn = options.detectEngine ?? ((family) => defaultDetectEngine(family, this.platform));
    this.runConversionFn = options.runConversion ?? defaultRunConversion;
  }

  /** 根据协议 token 查找对应的受控 PDF 文件路径；未签发的 token 一律返回 undefined。 */
  resolvePdfPath(token: string): string | undefined {
    return this.tokens.get(token);
  }

  private issueToken(pdfPath: string): string {
    const existing = this.pathTokens.get(pdfPath);
    if (existing && this.tokens.get(existing) === pdfPath) return existing;
    const token = randomUUID().replaceAll("-", "");
    this.tokens.set(token, pdfPath);
    this.pathTokens.set(pdfPath, token);
    return token;
  }

  private async getEngine(family: OfficeDocFamily): Promise<DetectedOfficeEngine | undefined> {
    const cached = this.detectedCache.get(family);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.detected;
    const detected = await this.detectEngineFn(family);
    // 探测成功长期缓存，未找到则 60 秒后允许重探（用户可能刚装完 Office/WPS）。
    this.detectedCache.set(family, {
      detected,
      expiresAt: detected ? Number.POSITIVE_INFINITY : now + NO_ENGINE_COOLDOWN_MS
    });
    return detected;
  }

  /** 将已授权的本地 Office 文档转为 PDF，命中磁盘缓存直接秒开。 */
  async convertToPdf(absolutePath: string): Promise<OfficePdfConvertResult> {
    const family = docFamilyForPath(absolutePath);
    if (!family) {
      return { ok: false, reason: "unsupported", message: "仅 Word（.doc/.docx）与 PowerPoint（.ppt/.pptx）支持高保真 PDF 转换" };
    }
    const detected = await this.getEngine(family);
    if (!detected) {
      return {
        ok: false,
        reason: "no-engine",
        message: "本机未检测到 LibreOffice、Microsoft Office 或 WPS，无法生成高保真 PDF。可使用内置轻预览或「用系统默认应用打开」。"
      };
    }
    let sourceStat;
    try {
      sourceStat = await stat(absolutePath);
    } catch {
      return { ok: false, reason: "failed", message: "源文件不存在或无法读取" };
    }
    const cacheKey = officePdfCacheKey(absolutePath, sourceStat.mtimeMs, sourceStat.size, detected.engine);
    const cachedPdfPath = join(this.cacheDir, `${cacheKey}.pdf`);

    if (await verifyValidPdf(cachedPdfPath)) {
      const token = this.issueToken(cachedPdfPath);
      return { ok: true, url: officePdfPreviewUrl(token), engine: detected.engine, cached: true };
    }

    const existing = this.inFlight.get(cacheKey);
    if (existing) return existing;

    const pending = this.performConversion(detected, family, absolutePath, cachedPdfPath)
      .finally(() => { this.inFlight.delete(cacheKey); });
    this.inFlight.set(cacheKey, pending);
    return pending;
  }

  private async performConversion(
    detected: DetectedOfficeEngine,
    family: OfficeDocFamily,
    absolutePath: string,
    cachedPdfPath: string
  ): Promise<OfficePdfConvertResult> {
    const workDir = await mkdtemp(join(tmpdir(), "pidesktop-office-work-"));
    try {
      await mkdir(this.cacheDir, { recursive: true });
      const ext = extname(absolutePath).toLowerCase();
      // 复制源文件到临时目录再转换，避免锁定用户工作区文件或留下临时副产物。
      const tempInput = join(workDir, `source${ext}`);
      const tempOutput = join(workDir, "output.pdf");
      await copyFile(absolutePath, tempInput);
      await this.runConversionFn(detected, family, tempInput, tempOutput, this.convertTimeoutMs);
      if (!(await verifyValidPdf(tempOutput))) {
        return { ok: false, reason: "failed", message: "转换引擎未产出有效的 PDF 文件（文件可能已损坏或受密码保护）" };
      }
      await copyFile(tempOutput, cachedPdfPath);
      void this.pruneCache();
      const token = this.issueToken(cachedPdfPath);
      return { ok: true, url: officePdfPreviewUrl(token), engine: detected.engine, cached: false };
    } catch (error) {
      const err = error as Error & { killed?: boolean };
      if (err?.killed || /timed?\s*out/iu.test(err?.message ?? "")) {
        return { ok: false, reason: "timeout", message: "高保真 PDF 转换超时，请尝试使用内置轻预览或外部应用打开" };
      }
      return { ok: false, reason: "failed", message: `高保真 PDF 转换失败：${err?.message || "未知错误"}` };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** 按最久未修改淘汰超限缓存文件，防止长期累积占用磁盘。 */
  private async pruneCache(): Promise<void> {
    try {
      const entries = await readdir(this.cacheDir);
      const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
      let total = 0;
      for (const name of entries) {
        if (!name.endsWith(".pdf")) continue;
        const full = join(this.cacheDir, name);
        const info = await stat(full).catch(() => undefined);
        if (!info?.isFile()) continue;
        files.push({ path: full, size: info.size, mtimeMs: info.mtimeMs });
        total += info.size;
      }
      if (total <= this.maxCacheBytes) return;
      files.sort((left, right) => left.mtimeMs - right.mtimeMs);
      for (const file of files) {
        if (total <= this.maxCacheBytes) break;
        await rm(file.path, { force: true }).catch(() => undefined);
        const token = this.pathTokens.get(file.path);
        if (token) {
          this.pathTokens.delete(file.path);
          this.tokens.delete(token);
        }
        total -= file.size;
      }
    } catch {
      // 清理失败不影响当前预览。
    }
  }
}
