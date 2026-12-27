import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { OfficeFileFormat, ToolExecution, WorkspaceDirectoryEntry, WorkspaceDirectoryListing, WorkspaceEntryResult, WorkspaceFilePreview, WorkspaceFileSearchEntry, WorkspaceFileSearchResult, WorkspaceFileStat, WorkspaceFileWriteResult } from "../shared/protocol.js";
import { IMAGE_PREVIEW_LIMIT_BYTES } from "../shared/protocol.js";

const textPreviewLimit = 1024 * 1024;
// 与聊天附件（readAttachmentSelection）保持一致：大于该体积的图片无法内联为
// base64 数据 URL 预览，渲染端会提示图片过大。
const imagePreviewLimit = IMAGE_PREVIEW_LIMIT_BYTES;

const markdownExtensions = new Set([".md", ".markdown", ".mdx"]);

/** 判断文件名是否为 draw.io 图表文件（`.drawio` 或 `.drawio.xml`）。 */
export function isDrawioFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.endsWith(".drawio") || lower.endsWith(".drawio.xml");
}
// 仅收录 Chromium 可解码的栅格格式（SVG 走下方文本/artifact 分支）。
const imageMimeTypes: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};
/**
 * 音视频：只收 Chromium 能解码的容器/编码，供聊天气泡的 <video> / <audio>
 * 直接引用工作区相对路径。`.mov` / `.avi` / `.mkv` 等容器 Chromium 不支持，
 * 收了也只会播不动，不如继续回 415 让调用方看到明确原因。
 *
 * `.ogg` 按音频处理（音频容器最常见形态）；同容器的视频版本用 `.ogv`。
 */
const mediaMimeTypes: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".opus": "audio/ogg"
};
/** Office 文档与表格：供右侧 OfficePreview 按扩展名渲染，原始字节经 pidesktop-file:// 流式读取。 */
const officeFormats: Record<string, OfficeFileFormat> = {
  ".docx": "docx",
  ".doc": "doc",
  ".xlsx": "xlsx",
  ".xls": "xls",
  ".csv": "csv",
  ".tsv": "tsv",
  ".pptx": "pptx",
  ".ppt": "ppt"
};

const officeMimeTypes: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint"
};

/**
 * pidesktop-file:// 协议可流式读取的扩展名 → Content-Type：PDF 走 Chromium
 * 内置查看器，Office 文档供右侧预览器按需拉取 ArrayBuffer，栅格图片供聊天气泡
 * <img> 直接引用工作区相对路径，音视频供 <video> / <audio> 播放。
 *
 * SVG 仍然不收：SVG 可携带脚本，且文本预览/artifact 分支已有专门通路。
 */
export const previewFileMimeTypes: Record<string, string> = { ".pdf": "application/pdf", ...officeMimeTypes, ...imageMimeTypes, ...mediaMimeTypes };

/** 协议可服务的文件类型；未知扩展名返回 undefined（调用方回 415）。 */
export function previewFileMimeType(filePath: string): string | undefined {
  return previewFileMimeTypes[extname(filePath).toLowerCase()];
}

/** 单段字节范围（end 含端点）。 */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * 解析 HTTP `Range` 头。
 *
 * 只支持单段 `bytes=start-end` / `bytes=start-` / `bytes=-suffix`：Chromium 的
 * 媒体栈发的就是单段请求，多段（`bytes=0-1,5-9`）按 RFC 7233 允许的「忽略 Range
 * 回整份」处理——多段响应的 multipart 拼装对本地文件没有收益，只增加出错面。
 *
 * 返回 `"ignore"` = 按整份响应；`"unsatisfiable"` = 回 416（客户端要求了文件
 * 范围之外的内容，或空文件的任意范围）。
 */
export function parseByteRange(rangeHeader: string | null | undefined, size: number): ByteRange | "ignore" | "unsatisfiable" {
  const raw = (rangeHeader ?? "").trim();
  if (!raw) return "ignore";
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(raw);
  if (!match) return "ignore";
  const [, startText = "", endText = ""] = match;
  if (!startText && !endText) return "ignore";
  if (!startText) {
    const suffixLength = Number(endText);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start >= size) return "unsatisfiable";
  if (!endText) return { start, end: size - 1 };
  const end = Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

export interface PreviewFileResponseOptions {
  filePath: string;
  size: number;
  mimeType: string;
  rangeHeader?: string | null;
  method?: string;
}

/**
 * 工作区预览文件的 HTTP 响应（200 整份 / 206 分段 / 416 越界）。
 *
 * 为什么必须有 Range：`<video>` 的媒体栈不是「下载整份再播」，而是先请求
 * `bytes=0-` 读 moov 等索引，再按播放位置续段。只回 200 整份时 Chromium 会
 * 退回「整文件缓冲」模式——大文件要等全部下载完才能播，seek 直接失效，
 * 部分 mp4（moov 在文件尾）连首帧都出不来。
 */
export function previewFileResponse({ filePath, size, mimeType, rangeHeader, method }: PreviewFileResponseOptions): Response {
  const range = parseByteRange(rangeHeader, size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
        "Access-Control-Allow-Origin": "*"
      }
    });
  }
  const partial = range === "ignore" ? undefined : range;
  const start = partial?.start ?? 0;
  const end = partial?.end ?? Math.max(0, size - 1);
  const headers: Record<string, string> = {
    "Content-Type": mimeType,
    "Content-Length": String(size === 0 ? 0 : end - start + 1),
    "Accept-Ranges": "bytes",
    // 同路径文件可能被重新生成（AI 覆盖写同名文件）：禁缓存但保留条件请求语义。
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    // 允许渲染页（dev http://localhost 与 prod file://）通过 fetch() 读取流式预览文件。
    "Access-Control-Allow-Origin": "*"
  };
  if (partial) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = partial ? 206 : 200;
  // HEAD 不读盘：媒体元素与网络栈常用 HEAD 探测长度/可播性。
  if (method?.toUpperCase() === "HEAD" || size === 0) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
  return new Response(stream, { status, headers });
}

const codeLanguages: Record<string, string> = {
  ".bash": "bash",
  ".bat": "dos",
  ".c": "c",
  ".cc": "cpp",
  ".cfg": "ini",
  ".cjs": "javascript",
  ".cmd": "dos",
  ".conf": "properties",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".cts": "typescript",
  ".cxx": "cpp",
  ".diff": "diff",
  ".dockerfile": "dockerfile",
  ".env": "properties",
  ".geojson": "json",
  ".go": "go",
  ".gql": "graphql",
  ".graphql": "graphql",
  ".h": "c",
  ".hh": "cpp",
  ".hpp": "cpp",
  ".htm": "html",
  ".html": "html",
  ".http": "http",
  ".hxx": "cpp",
  ".ini": "ini",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".json5": "json",
  ".jsonc": "json",
  ".jsonl": "json",
  ".jsx": "javascript",
  ".ksh": "bash",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".less": "less",
  ".lua": "lua",
  ".m": "objectivec",
  ".mjs": "javascript",
  ".mk": "makefile",
  ".mm": "objectivec",
  ".mts": "typescript",
  ".nginx": "nginx",
  ".patch": "diff",
  ".php": "php",
  ".pl": "perl",
  ".pm": "perl",
  ".properties": "properties",
  ".ps1": "powershell",
  ".psd1": "powershell",
  ".psm1": "powershell",
  ".py": "python",
  ".r": "r",
  ".rb": "ruby",
  ".rest": "http",
  ".rs": "rust",
  ".scss": "scss",
  ".sh": "bash",
  ".sql": "sql",
  ".svelte": "xml",
  ".swift": "swift",
  ".toml": "ini",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".vb": "vbnet",
  ".vue": "xml",
  ".wasm": "wasm",
  ".wat": "wasm",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".zsh": "bash"
};
const filenameLanguages: Record<string, string> = {
  ".bash_profile": "bash",
  ".bashrc": "bash",
  ".editorconfig": "ini",
  ".env": "properties",
  ".gitconfig": "ini",
  ".npmrc": "ini",
  ".profile": "bash",
  ".zprofile": "bash",
  ".zshrc": "bash",
  containerfile: "dockerfile",
  dockerfile: "dockerfile",
  gnumakefile: "makefile",
  makefile: "makefile",
  "nginx.conf": "nginx"
};

/** 按文件名（含 .env.* / Dockerfile.* 变体）或扩展名推断代码预览的高亮语言。 */
export function detectWorkspaceCodeLanguage(name: string, extension = extname(name).toLowerCase()): string | undefined {
  const lowerName = name.toLowerCase();
  const exact = filenameLanguages[lowerName];
  if (exact) return exact;
  if (lowerName.startsWith(".env.")) return "properties";
  if (lowerName.startsWith("dockerfile.") || lowerName.startsWith("containerfile.")) return "dockerfile";
  if (lowerName.endsWith(".nginx.conf")) return "nginx";
  return codeLanguages[extension];
}

export function safeRelativePath(workspace: string, filePath: string): string | undefined {
  if (!filePath.trim()) return undefined;
  const root = resolve(workspace);
  const target = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath);
  const value = relative(root, target);
  if (!value || value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value)) return undefined;
  return value.replaceAll(sep, "/");
}

export function changedWorkspaceFile(workspace: string | undefined, toolName: string, args: unknown): { relativePath: string } | undefined {
  if (!workspace || (toolName !== "edit" && toolName !== "write") || !args || typeof args !== "object") return undefined;
  const values = args as Record<string, unknown>;
  const path = values.path ?? values.file_path ?? values.filePath;
  if (typeof path !== "string") return undefined;
  const relativePath = safeRelativePath(workspace, path);
  return relativePath ? { relativePath } : undefined;
}

/**
 * 在主工作区 + 同组兄弟工作区集合中识别 edit/write 改动的文件：
 * - 命中主工作区时省略 `workspace` 字段（与单工作区语义逐字节一致）；
 * - 命中同组兄弟工作区时附带 `workspace` 标识所属仓，供产物预览与多仓 Checkpoint 回滚定位。
 */
export function changedWorkspaceFileInBoundary(
  workspace: string | undefined,
  extraWorkspaces: readonly string[] | undefined,
  toolName: string,
  args: unknown
): { relativePath: string; workspace?: string } | undefined {
  const primary = changedWorkspaceFile(workspace, toolName, args);
  if (primary) return primary;
  if (!extraWorkspaces || extraWorkspaces.length === 0) return undefined;
  const primaryKey = workspace ? resolve(workspace).toLowerCase() : "";
  for (const candidate of extraWorkspaces) {
    if (!candidate?.trim()) continue;
    const resolved = resolve(candidate);
    if (resolved.toLowerCase() === primaryKey) continue;
    const hit = changedWorkspaceFile(resolved, toolName, args);
    if (hit) return { relativePath: hit.relativePath, workspace: resolved };
  }
  return undefined;
}

/** edit/write 的产物数组形态（与 changedFile 单文件语义一致，供渲染端聚合）。 */
export function changedWorkspaceFiles(workspace: string | undefined, toolName: string, args: unknown): { relativePath: string }[] | undefined {
  const single = changedWorkspaceFile(workspace, toolName, args);
  return single ? [single] : undefined;
}

export function changedWorkspaceFilesInBoundary(
  workspace: string | undefined,
  extraWorkspaces: readonly string[] | undefined,
  toolName: string,
  args: unknown
): { relativePath: string; workspace?: string }[] | undefined {
  const single = changedWorkspaceFileInBoundary(workspace, extraWorkspaces, toolName, args);
  return single ? [single] : undefined;
}

/**
 * 纯读类工具：输出是文件内容/目录列表本身，对其结果做路径扫描误报率高，
 * 不参与“交付产物”识别。
 */
const readerToolNames = new Set([
  "read", "grep", "find", "ls", "cat", "head", "tail", "wc", "echo", "sed", "awk", "sort", "less", "more", "file"
]);

/** 不落盘工作区的内置工具：输出是清单/记忆/网页/问答文本，路径扫描误报率高。 */
const nonProducingToolNames = new Set(["ask_question", "recognize_images", "subagent", "memory_get"]);
const nonProducingToolPrefixes = ["todo_", "memory_", "browser_"];

/** 该工具调用可能产出工作区文件（bash 落盘、MCP 生图、扩展工具等），结果文本值得做产物扫描。 */
export function isArtifactProducingTool(toolName: string): boolean {
  if (toolName === "edit" || toolName === "write" || readerToolNames.has(toolName) || nonProducingToolNames.has(toolName)) return false;
  return !nonProducingToolPrefixes.some((prefix) => toolName.startsWith(prefix));
}

/**
 * 资产型交付扩展名（被动文件系统监听 / 目录扫描用）：
 * 聚焦图像、PDF、Office、演示/图表、音视频、压缩包、Markdown/HTML/CSV/3D/字体等
 * 真实产物，故意排除 .json/.txt/.xml/.yaml/.js/.ts 等易被测试/构建/配置工具高频
 * 触碰的工程文本文件（这些仍由显式命令参数与标准输出扫描识别）。
 */
export const passiveWatchArtifactExtensions = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".ico", ".svg",
  ".tif", ".tiff", ".heic", ".psd", ".ai", ".eps",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".csv", ".tsv", ".md", ".markdown", ".mdx", ".html", ".htm",
  ".epub", ".rtf", ".odt", ".ods", ".odp", ".tex",
  ".drawio", ".excalidraw", ".mmd", ".puml",
  ".zip", ".tar", ".gz", ".tgz", ".7z", ".rar",
  ".mp4", ".m4v", ".webm", ".ogv", ".mov", ".avi", ".mkv",
  ".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".flac", ".opus",
  ".geojson", ".ics",
  ".glb", ".gltf", ".obj", ".stl", ".fbx", ".usdz",
  ".ttf", ".otf", ".woff", ".woff2"
]);

/** 工具命令/结果文本中可识别为“交付产物”的文件扩展名（含 JSON/XML/YAML/TXT 等显式产出）。 */
const artifactExtensions = new Set([
  ...passiveWatchArtifactExtensions,
  ".json", ".jsonl", ".xml", ".yaml", ".yml", ".toml", ".sql", ".txt"
]);

/** 无论何种来源都绝不当作交付产物的工程依赖/版本控制/缓存目录。 */
const hardIgnoredArtifactSegments = new Set([
  "node_modules", ".git", ".svn", ".hg", ".next", ".nuxt", ".cache", ".turbo",
  ".vite", ".parcel-cache", "__pycache__", ".pytest_cache", ".mypy_cache",
  ".ruff_cache", ".venv", "venv", ".tox", ".gradle", ".DS_Store", "Thumbs.db"
]);

/** 被动监听与未显式点名目录扫描时的忽略目录：过滤构建产物目录与运行期内部目录，防 npm run build 等误报。 */
const passiveWatchIgnoredSegments = new Set([
  ...hardIgnoredArtifactSegments,
  "dist", "out", "build", "coverage", "target", ".pidesktop",
  "playwright-report", "test-results", ".idea", ".vscode"
]);

const PASSIVE_TEMP_SUFFIXES = [".tmp", ".temp", ".part", ".crdownload", ".swp", ".bak", ".pyc", ".pyo", ".map", ".tsbuildinfo", ".log", ".lock"];

/** 判断路径是否属于「被动监听 / 目录扫描」可认领的交付资产（自动排除构建/缓存/隐藏/临时文件）。 */
export function isPassiveWatchArtifactPath(relativePath: string, allowedRoots?: ReadonlySet<string>): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized) return false;
  const segments = normalized.split("/");
  const fileName = segments.at(-1) ?? "";
  if (!fileName || fileName.startsWith("~$") || fileName.startsWith(".")) return false;
  const lowerName = fileName.toLowerCase();
  if (PASSIVE_TEMP_SUFFIXES.some((suffix) => lowerName.endsWith(suffix))) return false;
  if (segments.some((segment) => hardIgnoredArtifactSegments.has(segment))) return false;
  const inAllowedRoot = allowedRoots && allowedRoots.size > 0
    ? [...allowedRoots].some((dir) => normalized.toLowerCase().startsWith(`${dir.toLowerCase()}/`))
    : false;
  if (!inAllowedRoot) {
    if (segments.some((segment) => passiveWatchIgnoredSegments.has(segment) || segment.startsWith("."))) return false;
  } else {
    if (segments.some((segment) => segment.startsWith("."))) return false;
  }
  return isDrawioFileName(fileName) || passiveWatchArtifactExtensions.has(extname(fileName).toLowerCase());
}

const artifactExtensionPattern = [...artifactExtensions]
  .map((ext) => ext.slice(1))
  .sort((a, b) => b.length - a.length)
  .join("|");

const ANSI_ESCAPE_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/gu;

/** 去除终端 ANSI 颜色/超链接转义序列，避免 `\x1b[32mreport.pdf\x1b[0m` 把 `32m` 粘到路径前。 */
function stripAnsiEscapes(text: string): string {
  return text.includes("\x1b") ? text.replace(ANSI_ESCAPE_PATTERN, "") : text;
}

/** 还原 Python `json.dumps` 默认产生的 `\uXXXX` 与双反斜杠 Windows 路径。 */
function decodeJsonEscapedPath(raw: string): string {
  let value = raw;
  if (value.includes("\\u")) {
    value = value.replace(/\\u([0-9a-fA-F]{4})/gu, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  }
  if (value.includes("\\\\")) {
    value = value.replace(/\\{2,}/gu, "\\");
  }
  return value;
}

/** 把 `file:///D:/a/b%20c.pdf` 解码为本地路径；非 file URI 原样返回。 */
function normalizeFileUri(raw: string): string {
  if (!/^file:\/\//iu.test(raw)) return raw;
  let pathPart = raw.replace(/^file:\/\/(?:localhost)?/iu, "");
  try {
    pathPart = decodeURIComponent(pathPart);
  } catch {
    // 保留原样
  }
  if (/^\/[A-Za-z]:[\\/]/u.test(pathPart)) pathPart = pathPart.slice(1);
  return pathPart;
}

/** 剥离 `saved:outputs/a.png` / `out:D:\work\a.png` 类键前缀；保留 Windows 盘符与 file://，过滤 http(s) URL。 */
function stripKeyPrefix(raw: string): string {
  if (/^[A-Za-z]:[\\/]/u.test(raw) || /^file:\/\//iu.test(raw)) return raw;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(raw)) return "";
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const after = raw.slice(colon + 1);
    return after;
  }
  return raw;
}

const artifactTokenPattern = new RegExp(
  `(?:file:\\/\\/[^\\s"'\`<>\\[\\](){}|;,=→➜➔✔✓✅•，。；：、！？【】“”‘’*]+|(?:[A-Za-z]:[\\\\/]|\\.{0,2}[\\\\/])?[^\\s"'\`<>\\[\\](){}|;,=→➜➔✔✓✅•，。；：、！？【】“”‘’*]+)\\.(?:${artifactExtensionPattern})(?![A-Za-z0-9])`,
  "giu"
);

const quotedSpanPattern = /"([^"\r\n]{1,360})"|'([^'\r\n]{1,360})'|`([^`\r\n]{1,360})`/gu;
const outputLinePrefixPattern = /^\s*(?:[-*•✔✓✅>→➜]\s+|\[[^\]]{1,16}\]\s+|(?:(?:saved|output|out|written|wrote|generated|created|exported|rendered|file|path|pdf|image|result)(?:\s+(?:to|at|as))?|(?:已保存|保存到|保存至|输出路径|已输出|输出|已生成|生成|已导出|导出))(?:\s*[:：=→]\s*|\s+))+/iu;
const lineArtifactEndPattern = new RegExp(`^([^"'\`<>\\[\\]{}|;*?=]+?\\.(?:${artifactExtensionPattern}))(?![A-Za-z0-9])`, "iu");
const illegalPathCharsPattern = /["'`<>{}|*?\x00-\x1f]/u;

const SHELL_PATH_TOKEN = `(?:"([^"\\r\\n]+)"|'([^'\\r\\n]+)'|\`([^\`\\r\\n]+)\`|([^\\s;&|()<>"'\`]+))`;

/**
 * 命令文本中显式写出的输出路径：-o/--output/--save* 的值、> / >> 重定向目标、
 * cp/mv/convert/tee/Copy-Item/Move-Item/Out-File/Set-Content 的目标参数（bash 与 powershell 通吃，
 * 支持单双引号与含空格/中文路径）。这是“脚本把文件写到哪”的最强信号。
 */
const bashOutputFlagPattern = new RegExp(
  `(?:^|[\\s;&|(])(?:-o|-O|--output|--output-file|--output-path|--out-file|--outfile|--save|--save-to|--save-path|--out|--outdir|--out-dir|--output-dir|--export|--download|--write|--dest|--destination|--target)(?:\\s*=\\s*|\\s+)${SHELL_PATH_TOKEN}`,
  "giu"
);
const bashRedirectPattern = new RegExp(
  `(?<![2&\\-=<>])(?:1)?>>?\\s*${SHELL_PATH_TOKEN}`,
  "giu"
);

function pickRegexToken(match: RegExpMatchArray): string {
  return match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";
}

/** 按顶层分隔符（`&&`/`||`/`;`/`|`/`\n`）切分命令段，尊重单双引号内的字符。 */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === "\"" && i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === ";" || ch === "|") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      if (ch === "|" && command[i + 1] === "|") i += 1;
      continue;
    }
    if (ch === "&" && command[i + 1] === "&") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

/** 轻量引号感知参数切分（剥离外层单/双引号，保留路径中的空格与反斜杠）。 */
function tokenizeShellArgs(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "\"" | "'" | null = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

const NON_ARTIFACT_GIT_SUBCOMMANDS = new Set([
  "checkout", "switch", "pull", "fetch", "merge", "rebase", "reset", "restore",
  "stash", "clone", "cherry-pick", "apply", "submodule", "status", "diff", "log", "show", "branch"
]);
const NON_ARTIFACT_PKG_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NON_ARTIFACT_PKG_SUBCOMMANDS = new Set(["install", "i", "ci", "add", "remove", "rm", "uninstall", "update", "up", "upgrade", "prune"]);
const NON_ARTIFACT_PY_MANAGERS = new Set(["pip", "pip3", "uv", "poetry", "conda"]);
const NON_ARTIFACT_PY_SUBCOMMANDS = new Set(["install", "sync", "uninstall", "add", "remove", "lock"]);
const NEUTRAL_SHELL_PREFIXES = new Set(["cd", "pushd", "popd", "set-location", "sl", "export", "set", "echo", "pwd", "get-location"]);

/**
 * 判定一条 shell 命令是否纯粹是版本控制同步或依赖包安装命令（如 `git pull` / `npm install`）。
 * 这类命令会批量改写工作区已有资源，被动文件系统监听必须跳过它们，避免把仓库旧图/依赖误认成 AI 交付产物。
 */
export function isNonArtifactShellCommand(toolName: string, args: unknown): boolean {
  if (toolName !== "bash" && toolName !== "powershell") return false;
  const command = (args as { command?: unknown } | undefined)?.command;
  if (typeof command !== "string" || !command.trim()) return false;
  const segments = splitShellSegments(command);
  if (segments.length === 0) return false;
  let sawMeaningful = false;
  for (const segment of segments) {
    const tokens = tokenizeShellArgs(segment);
    if (tokens.length === 0) continue;
    const head = tokens[0]!.toLowerCase().replace(/\.exe$/u, "");
    if (NEUTRAL_SHELL_PREFIXES.has(head)) continue;
    sawMeaningful = true;
    // 跳过如 `git -C dir pull` 里的旗标，找到第一个非旗标子命令
    const firstSub = tokens.slice(1).find((tok) => !tok.startsWith("-"))?.toLowerCase() ?? "";
    if (head === "git" && NON_ARTIFACT_GIT_SUBCOMMANDS.has(firstSub)) continue;
    if (NON_ARTIFACT_PKG_MANAGERS.has(head) && NON_ARTIFACT_PKG_SUBCOMMANDS.has(firstSub)) continue;
    if (NON_ARTIFACT_PY_MANAGERS.has(head) && NON_ARTIFACT_PY_SUBCOMMANDS.has(firstSub)) continue;
    return false;
  }
  return sawMeaningful;
}

interface PushCandidateOptions {
  /** 允许 `out/`/`dist/`/`build/`（显式命令目标或落在显式输出目录下时开启）。 */
  allowBuildDirs?: boolean;
  /** 允许的额外目录前缀（如 `--outdir out/icons`），其子文件跳过 `ignoredWorkspaceEntries` 的构建目录限制。 */
  allowedDirRoots?: ReadonlySet<string>;
  /** 精确当前工作目录（用于命令段内的 `cd subdir && ...`，相对路径只相对该目录解析）。 */
  exactBaseDir?: string;
  /** 除工作区根目录外，也尝试相对这些目录解析（用于 stdout 输出里的裸文件名补全）。 */
  baseDirs?: readonly string[];
}

function isIgnoredForArtifact(relativePath: string, options?: PushCandidateOptions): boolean {
  const segments = relativePath.split("/");
  if (segments.some((segment) => hardIgnoredArtifactSegments.has(segment))) return true;
  if (segments[0] === ".pidesktop" && segments[1] !== "downloads") return true;
  if (options?.allowBuildDirs) return false;
  if (options?.allowedDirRoots && options.allowedDirRoots.size > 0) {
    const lower = relativePath.toLowerCase();
    for (const dir of options.allowedDirRoots) {
      if (lower.startsWith(`${dir.toLowerCase()}/`)) return false;
    }
  }
  return segments.some((segment) => ignoredWorkspaceEntries.has(segment));
}

/**
 * 把单个疑似路径的 token 归一成工作区相对路径候选：工作区内、非忽略目录、
 * 扩展名属常见产物格式，去重并计入 totalCap 上限。
 */
function pushArtifactCandidate(
  root: string,
  rawToken: string,
  seen: Set<string>,
  candidates: string[],
  totalCap: number,
  options?: PushCandidateOptions
): void {
  if (candidates.length >= totalCap) return;
  let raw = stripKeyPrefix(normalizeFileUri(decodeJsonEscapedPath(rawToken.trim())));
  // 去掉结尾可能粘连的标点/引号（如 “已保存 fox.png。”）。
  raw = raw.replace(/[^A-Za-z0-9_.\\/\-\u4e00-\u9fff() ]+$/u, "").trim();
  // 兜底去掉扩展名后残余的非 ASCII 尾缀或空白/括号
  raw = raw.replace(/(\.[A-Za-z0-9]{1,10})[^A-Za-z0-9]+$/u, "$1");
  if (!raw || illegalPathCharsPattern.test(raw)) return;
  const bases = isAbsolute(raw)
    ? [root]
    : options?.exactBaseDir
      ? [resolve(root, ...options.exactBaseDir.split("/"))]
      : options?.baseDirs?.length
        ? [root, ...options.baseDirs.map((dir) => resolve(root, ...dir.split("/")))]
        : [root];
  for (const base of bases) {
    const candidatePath = base === root ? raw : resolve(base, raw);
    const relativePath = safeRelativePath(root, candidatePath);
    if (!relativePath) continue;
    const key = relativePath.toLowerCase();
    if (seen.has(key)) continue;
    if (isIgnoredForArtifact(relativePath, options)) continue;
    const extension = extname(relativePath).toLowerCase();
    if (!artifactExtensions.has(extension) && !isDrawioFileName(relativePath)) continue;
    seen.add(key);
    candidates.push(relativePath);
    if (candidates.length >= totalCap) return;
  }
}

function pushDirectoryHint(root: string, rawToken: string, seen: Set<string>, dirs: string[], baseDirs?: readonly string[]): void {
  if (dirs.length >= 12) return;
  let raw = stripKeyPrefix(normalizeFileUri(decodeJsonEscapedPath(rawToken.trim())));
  raw = raw.replace(/[\\/]+$/u, "").trim();
  if (!raw || raw === "." || raw === "./") return;
  // 若有明确文件扩展名（如 .png / .pdf / .py），不算目录线索
  if (extname(raw)) return;
  const bases = isAbsolute(raw) || !baseDirs?.length ? [root] : [root, ...baseDirs.map((dir) => resolve(root, ...dir.split("/")))];
  for (const base of bases) {
    const candidatePath = base === root ? raw : resolve(base, raw);
    const relativePath = safeRelativePath(root, candidatePath);
    if (!relativePath) continue;
    if (relativePath.split("/").some((segment) => hardIgnoredArtifactSegments.has(segment))) continue;
    if (relativePath.split("/")[0] === ".pidesktop") continue;
    const key = relativePath.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(relativePath);
    return;
  }
}

interface CommandArtifactAnalysis {
  /** 显式输出目标文件（-o/--output/重定向/cp/mv/Out-File 等，跳过 mtime 门槛）。 */
  explicitFiles: string[];
  /** 命令中显式给出的输出目录（--outdir/--output-dir/-o <dir>/cp <src> <dir>）。 */
  outputDirs: string[];
  /** 命令中 `cd` / `pushd` / `Set-Location` 切换的工作区子目录。 */
  workingDirs: string[];
  /** 命令中作为位置参数或内联脚本文本提及的工作区产物路径（需过 mtime 门槛）。 */
  mentionedFiles: string[];
}

function analyzeBashCommandArtifacts(workspace: string, command: string): CommandArtifactAnalysis {
  const root = resolve(workspace);
  const workingDirSeen = new Set<string>();
  const workingDirs: string[] = [];
  const outputDirSeen = new Set<string>();
  const outputDirs: string[] = [];
  const fileSeen = new Set<string>();
  const explicitFiles: string[] = [];
  const segments = splitShellSegments(command);

  // 第一遍：收集 cd / pushd / Set-Location 切换的子目录（供后续相对路径解析）。
  let activeWorkingDir: string | undefined;
  const segmentWorkingDirs: Array<string | undefined> = [];
  for (const segment of segments) {
    const tokens = tokenizeShellArgs(segment);
    const head = tokens[0]?.toLowerCase().replace(/\.exe$/u, "") ?? "";
    if (head === "cd" || head === "pushd" || head === "set-location" || head === "sl") {
      let target: string | undefined;
      for (let i = 1; i < tokens.length; i += 1) {
        const tok = tokens[i]!;
        if (tok === "-Path" || tok === "-LiteralPath" || tok === "-path" || tok === "-literalpath") {
          target = tokens[i + 1];
          break;
        }
        if (!tok.startsWith("-")) {
          target = tok;
          break;
        }
      }
      if (target) {
        const base = activeWorkingDir ? resolve(root, ...activeWorkingDir.split("/")) : root;
        const resolved = safeRelativePath(root, isAbsolute(target) ? target : resolve(base, target));
        activeWorkingDir = resolved;
        if (resolved && !workingDirSeen.has(resolved.toLowerCase())) {
          workingDirSeen.add(resolved.toLowerCase());
          workingDirs.push(resolved);
        }
      }
    }
    segmentWorkingDirs.push(activeWorkingDir);
  }

  const explicitOpts = (segDir?: string): PushCandidateOptions => ({
    allowBuildDirs: true,
    ...(segDir ? { exactBaseDir: segDir } : {})
  });

  // 逐段解析显式输出旗标与重定向（按当前段 cd 后的工作目录精确定位，支持引号与含空格路径）。
  for (let idx = 0; idx < segments.length; idx += 1) {
    const segment = segments[idx]!;
    const segDir = segmentWorkingDirs[idx];
    const opts = explicitOpts(segDir);
    for (const pattern of [bashOutputFlagPattern, bashRedirectPattern]) {
      for (const match of segment.matchAll(pattern)) {
        const token = pickRegexToken(match);
        if (!token) continue;
        const beforeCount = explicitFiles.length;
        pushArtifactCandidate(root, token, fileSeen, explicitFiles, 32, opts);
        if (explicitFiles.length === beforeCount) {
          pushDirectoryHint(root, token, outputDirSeen, outputDirs, segDir ? [segDir] : workingDirs);
        }
        if (explicitFiles.length >= 32) break;
      }
    }
  }

  // 命令段级语义解析：cp/mv/copy/move/Copy-Item/Move-Item/convert/magick/tee/Out-File/Set-Content/Add-Content。
  for (let idx = 0; idx < segments.length; idx += 1) {
    const tokens = tokenizeShellArgs(segments[idx]!);
    if (tokens.length < 2) continue;
    const head = tokens[0]!.toLowerCase().replace(/\.exe$/u, "");
    const segDir = segmentWorkingDirs[idx];
    const opts = explicitOpts(segDir);

    if (head === "out-file" || head === "set-content" || head === "add-content") {
      let target: string | undefined;
      for (let i = 1; i < tokens.length; i += 1) {
        const lower = tokens[i]!.toLowerCase();
        if (lower === "-filepath" || lower === "-path" || lower === "-literalpath") {
          target = tokens[i + 1];
          break;
        }
      }
      if (!target) {
        for (let i = 1; i < tokens.length; i += 1) {
          const tok = tokens[i]!;
          if (tok.startsWith("-")) {
            // 跳过带值参数（如 -Encoding utf8）
            const lower = tok.toLowerCase();
            if (lower === "-encoding" || lower === "-width" || lower === "-value" || lower === "-stream") i += 1;
            continue;
          }
          target = tok;
          break;
        }
      }
      if (target) pushArtifactCandidate(root, target, fileSeen, explicitFiles, 32, opts);
      continue;
    }

    if (head === "tee") {
      for (let i = 1; i < tokens.length; i += 1) {
        const tok = tokens[i]!;
        if (tok.startsWith("-")) continue;
        pushArtifactCandidate(root, tok, fileSeen, explicitFiles, 32, opts);
      }
      continue;
    }

    if (head === "cp" || head === "mv" || head === "copy" || head === "move" || head === "copy-item" || head === "move-item" || head === "convert" || head === "magick") {
      let dest: string | undefined;
      const positionals: string[] = [];
      for (let i = 1; i < tokens.length; i += 1) {
        const tok = tokens[i]!;
        const lower = tok.toLowerCase();
        if (lower === "-destination" || lower === "-t" || lower === "--target-directory") {
          dest = tokens[i + 1];
          i += 1;
          continue;
        }
        if (lower === "-path" || lower === "-literalpath") {
          const src = tokens[i + 1];
          if (src) positionals.push(src);
          i += 1;
          continue;
        }
        if (tok.startsWith("-")) continue;
        // 去掉命令末尾的重定向标记之后的参数
        if (tok === ">" || tok === ">>" || tok === "2>" || tok.startsWith(">")) break;
        positionals.push(tok);
      }
      const target = dest ?? (positionals.length >= 2 ? positionals.at(-1) : undefined);
      if (target) {
        const beforeCount = explicitFiles.length;
        pushArtifactCandidate(root, target, fileSeen, explicitFiles, 32, opts);
        if (explicitFiles.length === beforeCount) {
          pushDirectoryHint(root, target, outputDirSeen, outputDirs, segDir ? [segDir] : workingDirs);
          // cp/mv <src.png> <outputs/>：把源文件名拼到目标目录
          const sources = dest ? positionals : positionals.slice(0, -1);
          for (const src of sources) {
            const name = basename(src.replaceAll("\\", "/"));
            if (name && artifactExtensions.has(extname(name).toLowerCase())) {
              pushArtifactCandidate(root, `${target.replace(/[\\/]+$/u, "")}/${name}`, fileSeen, explicitFiles, 32, opts);
            }
          }
        }
      }
      continue;
    }

    // 通用脚本位置目录线索（如 `python slice_icons.py raw.png outputs/icons`）：收集看起来像工作区目录的位置参数
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.startsWith("-")) continue;
      if (tok.includes("/") || tok.includes("\\")) {
        pushDirectoryHint(root, tok, outputDirSeen, outputDirs, segDir ? [segDir] : workingDirs);
      }
    }
  }

  // 命令里任意提及的产物路径（如 `python -c "plt.savefig('outputs/chart.png')"` 或位置参数）：
  // 仅作 mtime 候选，不污染 explicitFiles（避免影响 runtime-checkpoint 的写前快照精度）。
  const mentionedSeen = new Set<string>();
  const mentionedFiles: string[] = [];
  const allowedDirRoots = new Set(outputDirs);
  const mentionOpts: PushCandidateOptions = {
    allowedDirRoots,
    baseDirs: workingDirs
  };
  for (const match of command.matchAll(quotedSpanPattern)) {
    const inner = match[1] ?? match[2] ?? match[3] ?? "";
    if (!inner) continue;
    pushArtifactCandidate(root, inner, mentionedSeen, mentionedFiles, 48, mentionOpts);
    for (const sub of inner.matchAll(artifactTokenPattern)) {
      pushArtifactCandidate(root, sub[0], mentionedSeen, mentionedFiles, 48, mentionOpts);
    }
  }
  for (const match of command.matchAll(artifactTokenPattern)) {
    pushArtifactCandidate(root, match[0], mentionedSeen, mentionedFiles, 48, mentionOpts);
  }

  return { explicitFiles, outputDirs, workingDirs, mentionedFiles };
}

/**
 * 从 bash/powershell 命令文本中提取“脚本显式写文件”的路径候选（-o/--output/重定向/cp/mv/tee/Out-File）。
 * 纯函数不做磁盘校验，存在性由调用方异步 stat 完成。
 */
export function artifactCandidatesFromBashCommand(workspace: string | undefined, command: string): string[] {
  if (!workspace || !command) return [];
  return analyzeBashCommandArtifacts(workspace, command).explicitFiles;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

interface OutputArtifactScanOptions {
  baseDirs?: readonly string[];
  allowedDirRoots?: ReadonlySet<string>;
}

/**
 * 从工具结果文本中提取“看起来像已落盘文件路径”的候选（相对路径或绝对路径均可，
 * 不做措辞判断——技能脚本常打印裸路径或 “[OK] 报告.pdf” 这类无保存指示词的行）。
 * 支持：ANSI 色彩转义清洗、JSON `\uXXXX`/`\\` 解码、`file://` URI、带空格/括号的
 * 引号路径与工作区前缀路径、以及 `cd`/输出目录相对路径补全。
 * cat 内容/git log/目录清单里的提及也在此阶段放行，误报由 existingWorkspaceFiles
 * 的 mtime 门槛剔除：本次调用没写过的文件修改时间早于执行开始。
 */
export function artifactCandidatesFromOutput(
  workspace: string | undefined,
  output: string,
  options?: OutputArtifactScanOptions
): string[] {
  if (!workspace || !output) return [];
  const root = resolve(workspace);
  const cleaned = stripAnsiEscapes(output);
  const seen = new Set<string>();
  const allCandidates: string[] = [];
  const candidateOpts: PushCandidateOptions = {
    ...(options?.baseDirs?.length ? { baseDirs: options.baseDirs } : {}),
    ...(options?.allowedDirRoots?.size ? { allowedDirRoots: options.allowedDirRoots } : {})
  };
  const scanCap = 400;

  // 1. 逐行识别：命中「工作区根路径前缀（兼容工作区路径与文件名含空格/括号）」或「去前缀裸行路径」。
  const rootSlashes = root.replaceAll("\\", "/").replace(/\/+$/u, "");
  const rootPrefixPattern = new RegExp(
    `${escapeRegExp(rootSlashes).replaceAll("/", "[\\\\/]")}[\\\\/][^\\r\\n"'\`<>|*?;]+?\\.(?:${artifactExtensionPattern})(?![A-Za-z0-9])`,
    "giu"
  );
  for (const line of cleaned.split(/\r?\n/u)) {
    if (allCandidates.length >= scanCap) break;
    if (!line.trim()) continue;
    const decodedLine = line.includes("\\u") || line.includes("\\\\") ? decodeJsonEscapedPath(line) : line;
    for (const variant of decodedLine === line ? [line] : [line, decodedLine]) {
      for (const match of variant.matchAll(rootPrefixPattern)) {
        pushArtifactCandidate(root, match[0], seen, allCandidates, scanCap, candidateOpts);
      }
      const trimmedLine = variant.trim();
      const stripped = variant.replace(outputLinePrefixPattern, "").trim();
      const prefixStripped = stripped.length > 0 && stripped !== trimmedLine;
      if (stripped) {
        const lineMatch = lineArtifactEndPattern.exec(stripped);
        const matched = lineMatch?.[1]?.trim();
        if (matched) {
          const looksLikePath = prefixStripped
            || /^(?:[A-Za-z]:[\\/]|\.{0,2}[\\/]|file:\/\/)/iu.test(matched)
            || !matched.includes(" ")
            || (/[\\/]/u.test(matched) && !matched.slice(0, matched.search(/[\\/]/u)).includes(" "));
          if (looksLikePath) {
            pushArtifactCandidate(root, matched, seen, allCandidates, scanCap, candidateOpts);
          }
        }
      }
    }
  }

  // 2. 引号内路径（支持含空格/括号的相对或绝对路径，以及 JSON 字符串里的 Windows/Unicode 路径）。
  for (const match of cleaned.matchAll(quotedSpanPattern)) {
    if (allCandidates.length >= scanCap) break;
    const inner = match[1] ?? match[2] ?? match[3] ?? "";
    if (!inner || !inner.includes(".") || /[,;!?，。；！？]/u.test(inner)) continue;
    pushArtifactCandidate(root, inner, seen, allCandidates, scanCap, candidateOpts);
  }

  // 3. 常规无空格 token 扫描（含 file:// URI 与剥离 key:/= 粘连前缀）。
  for (const match of cleaned.matchAll(artifactTokenPattern)) {
    if (allCandidates.length >= scanCap) break;
    pushArtifactCandidate(root, match[0], seen, allCandidates, scanCap, candidateOpts);
  }

  // 若超长日志里提及了上百个旧文件，保留前 40 + 后 80（脚本汇总与最终落盘路径通常在末尾）。
  if (allCandidates.length > 120) {
    return [...allCandidates.slice(0, 40), ...allCandidates.slice(-80)];
  }
  return allCandidates;
}

/** 从输出文本里提取形如 `outputs/icons` 的工作区子目录线索（用于静默批处理脚本的兜底扫描）。 */
function directoryHintsFromOutput(workspace: string, output: string, baseDirs?: readonly string[]): string[] {
  if (!output) return [];
  const root = resolve(workspace);
  const cleaned = stripAnsiEscapes(output);
  const seen = new Set<string>();
  const dirs: string[] = [];
  const dirPattern = /(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[^\s"'`<>\[\](){}|;,=→➜➔✔✓✅•，。；：、！？【】“”‘’*]+[\\/])+[^\s"'`<>\[\](){}|;,=→➜➔✔✓✅•，。；：、！？【】“”‘’*.]*/gu;
  for (const match of cleaned.matchAll(dirPattern)) {
    if (dirs.length >= 12) break;
    pushDirectoryHint(root, match[0], seen, dirs, baseDirs);
  }
  return dirs;
}

/**
 * 对候选产物做存在性校验：仅保留工作区内真实存在的普通文件（含符号链接落点校验）。
 * 传入 minModifiedAt（工具执行的开始时刻）时还要求文件修改时间不早于它——输出文本
 * “被提及”的旧文件不是本次调用写出的，据此剔除；命令里显式写出的路径（-o/重定向/
 * cp/mv）不传该门槛，cp -p/mv 保留旧 mtime 的目标也按产物对待。限制数量防止超长
 * 输出拖慢回填。供 pi-runtime 在工具结束后异步调用。
 */
export async function existingWorkspaceFiles(
  workspace: string | undefined,
  candidates: string[],
  options?: { minModifiedAt?: number; maxResults?: number; bypassMtimeKeys?: ReadonlySet<string> }
): Promise<{ relativePath: string }[]> {
  if (!workspace || candidates.length === 0) return [];
  const rootReal = await realpath(resolve(workspace)).catch(() => undefined);
  if (!rootReal) return [];
  const maxResults = options?.maxResults ?? 32;
  const found: { relativePath: string }[] = [];
  const seen = new Set<string>();
  for (const relativePath of candidates) {
    if (found.length >= maxResults) break;
    const key = relativePath.toLowerCase();
    if (seen.has(key)) continue;
    const candidate = resolve(rootReal, ...relativePath.split("/"));
    const info = await stat(candidate).catch(() => undefined);
    if (!info?.isFile()) continue;
    const bypassMtime = options?.bypassMtimeKeys?.has(key) === true;
    if (!bypassMtime && options?.minModifiedAt !== undefined && info.mtimeMs < options.minModifiedAt) continue;
    const real = await realpath(candidate).catch(() => candidate);
    if (real !== rootReal && !safeRelativePath(rootReal, real)) continue;
    seen.add(key);
    found.push({ relativePath });
  }
  return found;
}

/** mtime 门槛的回退量：容忍事件时间戳与文件系统时间戳之间的微小偏差。 */
export const ARTIFACT_MTIME_SLACK_MS = 5_000;

/** 实时文件系统监听捕获的单条产物候选。 */
export interface WatchedArtifactCandidate {
  relativePath: string;
  /** `"rename"` 表示新建/改名/移入（如 unzip/mv/临时文件 rename 落盘，可放行保留旧 mtime 的文件）。 */
  eventType?: string;
}

/** 扫描指定工作区目录（浅层，最多 2 层）里在本次执行窗口内落盘的资产文件。 */
async function scanDirectoriesForRecentArtifacts(
  workspace: string,
  dirs: readonly string[],
  minModifiedAt: number,
  allowedDirRoots: ReadonlySet<string>,
  maxResults = 32
): Promise<{ relativePath: string }[]> {
  if (dirs.length === 0) return [];
  const rootReal = await realpath(resolve(workspace)).catch(() => undefined);
  if (!rootReal) return [];
  const found: { relativePath: string }[] = [];
  const seen = new Set<string>();
  const queue: Array<{ rel: string; depth: number }> = dirs.map((rel) => ({ rel, depth: 0 }));
  let inspected = 0;

  while (queue.length > 0 && found.length < maxResults && inspected < 1_000) {
    const { rel, depth } = queue.shift()!;
    const dirAbs = resolve(rootReal, ...rel.split("/"));
    const dirReal = await realpath(dirAbs).catch(() => undefined);
    if (!dirReal || (dirReal !== rootReal && !safeRelativePath(rootReal, dirReal))) continue;
    const dirents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const dirent of dirents) {
      if (found.length >= maxResults || inspected >= 1_000) break;
      inspected += 1;
      if (!dirent.name || dirent.name.startsWith(".") || hardIgnoredArtifactSegments.has(dirent.name)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (depth < 2) queue.push({ rel: childRel, depth: depth + 1 });
        continue;
      }
      if (!dirent.isFile()) continue;
      if (!isPassiveWatchArtifactPath(childRel, allowedDirRoots)) continue;
      const key = childRel.toLowerCase();
      if (seen.has(key)) continue;
      const info = await stat(resolve(rootReal, ...childRel.split("/"))).catch(() => undefined);
      if (!info?.isFile() || info.mtimeMs < minModifiedAt) continue;
      seen.add(key);
      found.push({ relativePath: childRel });
    }
  }
  return found;
}

/**
 * 工具调用的交付产物判定（产出型工具专用，实时路径与会话恢复路径共用）：
 * 1. bash/powershell 命令里显式写出的路径（-o/--output/重定向/cp/mv/tee/Out-File）只做存在性校验；
 * 2. 命令提及路径（如内联脚本/位置参数）与输出文本扫描到的候选须通过 mtime 门槛；
 * 3. 命令/输出点名的目标目录（如 `--outdir outputs/icons`）做浅层新鲜文件扫描；
 * 4. 实时文件系统监听捕获的新落盘资产（跳过 git pull / npm install 等非产物命令）一并核验合并。
 * 返回去重后的工作区相对路径。
 */
export async function collectProducedArtifacts(
  workspace: string | undefined,
  toolName: string,
  args: unknown,
  output: string | undefined,
  startedAt: number,
  options?: { watchedCandidates?: readonly WatchedArtifactCandidate[]; maxResults?: number }
): Promise<{ relativePath: string }[]> {
  if (!workspace || !isArtifactProducingTool(toolName)) return [];
  const maxResults = options?.maxResults ?? 32;
  const minModifiedAt = startedAt - ARTIFACT_MTIME_SLACK_MS;
  const command = (toolName === "bash" || toolName === "powershell")
    ? (args as { command?: unknown } | undefined)?.command
    : undefined;
  const analysis = typeof command === "string" ? analyzeBashCommandArtifacts(workspace, command) : undefined;
  const commandCandidates = analysis?.explicitFiles ?? [];
  const commandMentioned = analysis?.mentionedFiles ?? [];
  const outputDirs = analysis?.outputDirs ?? [];
  const workingDirs = analysis?.workingDirs ?? [];
  const allowedDirRoots = new Set(outputDirs);
  const outputDirHints = directoryHintsFromOutput(workspace, output ?? "", workingDirs);
  const baseDirs = [...new Set([...workingDirs, ...outputDirs, ...outputDirHints])];
  const outputCandidates = artifactCandidatesFromOutput(workspace, output ?? "", {
    baseDirs,
    allowedDirRoots
  });

  // 仅当不是纯版本同步 / 依赖安装命令时，才合并目录兜底扫描与实时监听产物。
  const skipPassive = isNonArtifactShellCommand(toolName, args);
  const scanDirs = skipPassive
    ? []
    : [...new Set([...outputDirs, ...outputDirHints])];
  const watchedCandidates = skipPassive ? [] : (options?.watchedCandidates ?? []);
  const watchedPaths: string[] = [];
  const watchedBypassMtime = new Set<string>();
  for (const item of watchedCandidates) {
    if (!isPassiveWatchArtifactPath(item.relativePath, allowedDirRoots)) continue;
    watchedPaths.push(item.relativePath);
    if (item.eventType === "rename") watchedBypassMtime.add(item.relativePath.toLowerCase());
  }

  const freshMentioned = [...new Set([...commandMentioned, ...outputCandidates])];
  const [commandFiles, outputFiles, dirFiles, watchedFiles] = await Promise.all([
    commandCandidates.length > 0 ? existingWorkspaceFiles(workspace, commandCandidates, { maxResults }) : Promise.resolve([]),
    freshMentioned.length > 0
      ? existingWorkspaceFiles(workspace, freshMentioned, { minModifiedAt, maxResults })
      : Promise.resolve([]),
    scanDirs.length > 0
      ? scanDirectoriesForRecentArtifacts(workspace, scanDirs, minModifiedAt, allowedDirRoots, maxResults)
      : Promise.resolve([]),
    watchedPaths.length > 0
      ? existingWorkspaceFiles(workspace, watchedPaths, { minModifiedAt, maxResults, bypassMtimeKeys: watchedBypassMtime })
      : Promise.resolve([])
  ]);
  const merged = new Map<string, { relativePath: string }>();
  for (const item of [...commandFiles, ...outputFiles, ...dirFiles, ...watchedFiles]) {
    if (merged.size >= maxResults) break;
    const key = item.relativePath.toLowerCase();
    if (!merged.has(key)) merged.set(key, item);
  }
  return [...merged.values()];
}

const DELIVERABLE_STAT_BATCH = 32;

/**
 * 批量复核工作区相对路径是否仍作为普通文件存在于磁盘。
 *
 * 用于回合结束（`agent_settled`）与历史会话恢复时剔除「回合中途写出、随后被删掉」
 * 的临时产物，避免交付产物面板列出已不存在的文件。
 *
 * 容错口径：
 * - 工作区根目录自身不存在/不可访问时返回 `undefined`（调用方保留原状，避免离线盘或
 *   临时失联把整条历史会话的交付产物清空）；
 * - 合法路径按 `resolve(workspace, ...)` 检查 `stat().isFile()`（兼容 Windows 目录
 *   junction，同 `readWorkspaceFilePreview`），拒绝越界路径与逃逸出工作区的符号链接；
 * - 无 12 条输出扫描上限，对路径去重分批并发 stat。
 */
export async function filterExistingWorkspacePaths(
  workspace: string | undefined,
  relativePaths: readonly string[]
): Promise<Set<string> | undefined> {
  if (!workspace || relativePaths.length === 0) return undefined;
  const root = resolve(workspace);
  const rootInfo = await stat(root).catch(() => undefined);
  if (!rootInfo?.isDirectory()) return undefined;
  const rootReal = await realpath(root).catch(() => root);
  const unique = [...new Set(relativePaths)];
  const existing = new Set<string>();
  for (let offset = 0; offset < unique.length; offset += DELIVERABLE_STAT_BATCH) {
    const batch = unique.slice(offset, offset + DELIVERABLE_STAT_BATCH);
    const checks = await Promise.all(batch.map(async (relativePath): Promise<string | undefined> => {
      const normalized = safeRelativePath(root, relativePath);
      if (!normalized || isAbsolute(relativePath)) return undefined;
      const candidate = resolve(root, ...normalized.split("/"));
      const entryInfo = await lstat(candidate).catch(() => undefined);
      if (!entryInfo) return undefined;
      if (entryInfo.isSymbolicLink()) {
        const real = await realpath(candidate).catch(() => undefined);
        if (!real || (real !== rootReal && !safeRelativePath(rootReal, real))) return undefined;
        const targetInfo = await stat(candidate).catch(() => undefined);
        return targetInfo?.isFile() ? relativePath : undefined;
      }
      return entryInfo.isFile() ? relativePath : undefined;
    }));
    for (const item of checks) {
      if (item !== undefined) existing.add(item);
    }
  }
  return existing;
}

/**
 * 按「已确认磁盘缺失的路径集合」裁剪单条执行记录的 `changedFile` / `changedFiles`：
 * 只剔除明确命中的缺失路径，不误伤并发异步回填新加入的产物；无命中时原样返回同一对象
 * 引用（不触发下游增量补丁）；有命中时返回去掉失效项的新对象，保留原始调用参数/输出/patch。
 */
export function pruneExecutionMissingFiles(
  execution: ToolExecution,
  missingPaths: ReadonlySet<string>
): ToolExecution {
  if (missingPaths.size === 0) return execution;
  const nextChangedFile = execution.changedFile && !missingPaths.has(execution.changedFile.relativePath)
    ? execution.changedFile
    : undefined;
  const hadChangedFiles = execution.changedFiles !== undefined;
  const filteredFiles = execution.changedFiles?.filter((item) => !missingPaths.has(item.relativePath));
  const nextChangedFiles = filteredFiles && filteredFiles.length > 0 ? filteredFiles : undefined;
  const fileUnchanged = nextChangedFile === execution.changedFile;
  const filesUnchanged = !hadChangedFiles
    ? nextChangedFiles === undefined
    : (nextChangedFiles !== undefined && nextChangedFiles.length === execution.changedFiles!.length);
  if (fileUnchanged && filesUnchanged) return execution;
  const updated: ToolExecution = { ...execution };
  if (nextChangedFile) updated.changedFile = nextChangedFile;
  else delete updated.changedFile;
  if (nextChangedFiles) updated.changedFiles = nextChangedFiles;
  else delete updated.changedFiles;
  return updated;
}

async function readPrefix(path: string, limit: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const BINARY_SAMPLE_BYTES = 64 * 1024;

/** 仅扫描前 64 KiB 判定二进制；对 <=64 KiB 文本直接返回已解码字符串，避免大文件二次 UTF-8 解码与百万元素数组分配。 */
function decodeTextIfNotBinary(buffer: Buffer): string | undefined {
  if (buffer.includes(0)) return undefined;
  const sample = buffer.length <= BINARY_SAMPLE_BYTES ? buffer : buffer.subarray(0, BINARY_SAMPLE_BYTES);
  const sampleText = sample.toString("utf8");
  const threshold = Math.max(2, sampleText.length * 0.01);
  let replacements = 0;
  for (let i = 0; i < sampleText.length; i += 1) {
    if (sampleText.charCodeAt(i) === 0xfffd) {
      replacements += 1;
      if (replacements > threshold) return undefined;
    }
  }
  return buffer.length <= BINARY_SAMPLE_BYTES ? sampleText : buffer.toString("utf8");
}

export async function readWorkspaceFilePreview(workspace: string, requestedPath: string): Promise<WorkspaceFilePreview> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("预览文件路径必须位于当前工作区内");

  // 工作区内的目录链接（Windows junction / 指向目录的符号链接）允许点击浏览与预览，
  // 与资源管理器一致——Windows 上 git 检出默认不产生链接，链接几乎必然是用户自建的。
  // 但目标文件自身若是逃逸到工作区外的符号链接仍然拒绝，防止仓库内预置链接读取任意文件。
  const root = resolve(workspace);
  const candidate = resolve(root, ...relativePath.split("/"));
  const entryInfo = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (entryInfo === undefined) throw new Error("文件不存在或已被删除");
  if (entryInfo.isSymbolicLink()) {
    const rootReal = await realpath(root);
    if (!safeRelativePath(rootReal, await realpath(candidate))) throw new Error("预览文件路径必须位于当前工作区内");
  }
  const info = await stat(candidate);
  if (!info.isFile()) throw new Error("只能预览普通文件");

  const name = basename(candidate);
  const extension = extname(name).toLowerCase();
  const base = { relativePath, name, size: info.size, workspace: root };
  const imageMimeType = imageMimeTypes[extension];
  if (imageMimeType) {
    if (info.size > imagePreviewLimit) return { ...base, kind: "binary", mimeType: imageMimeType };
    const data = await readPrefix(candidate, imagePreviewLimit);
    return { ...base, kind: "image", mimeType: imageMimeType, data: data.toString("base64") };
  }
  // PDF 由自定义协议 pidesktop-file:// 流式加载（渲染端 iframe 内 Chromium 查看器），
  // 不在此处读取内容，避免大文件在 IPC 与渲染内存中复制。
  if (extension === ".pdf") return { ...base, kind: "pdf" };
  // Office 二进制/OOXML 文档（docx/doc/xlsx/xls/pptx/ppt）由 OfficePreview 通过
  // pidesktop-file:// 流式读取或主进程本机转换，不在 IPC 内联大文件字节。
  const officeFormat = officeFormats[extension];
  if (officeFormat && officeFormat !== "csv" && officeFormat !== "tsv") {
    return { ...base, kind: "office", officeFormat, mimeType: officeMimeTypes[extension] };
  }

  const data = await readPrefix(candidate, textPreviewLimit);
  const content = decodeTextIfNotBinary(data);
  if (content === undefined) return { ...base, kind: "binary" };
  const truncated = info.size > data.length || undefined;
  if (officeFormat === "csv" || officeFormat === "tsv") {
    return { ...base, kind: "office", officeFormat, language: "text", mimeType: officeMimeTypes[extension], content, truncated };
  }
  if (markdownExtensions.has(extension)) return { ...base, kind: "markdown", language: "markdown", content, truncated };
  if (isDrawioFileName(name)) return { ...base, kind: "drawio", language: "xml", content, truncated };
  if (extension === ".html" || extension === ".htm") return { ...base, kind: "html", language: "html", content, truncated };
  if (extension === ".svg") return { ...base, kind: "svg", language: "svg", content, truncated };
  const language = detectWorkspaceCodeLanguage(name, extension);
  if (language) return { ...base, kind: "code", language, content, truncated };
  return { ...base, kind: "text", language: "text", content, truncated };
}

export async function writeWorkspaceFile(workspace: string, requestedPath: string, content: string): Promise<WorkspaceFileWriteResult> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("写入文件路径必须位于当前工作区内");
  const rootReal = await realpath(resolve(workspace));
  const withinRoot = (real: string): boolean => real === rootReal || Boolean(safeRelativePath(rootReal, real));
  const candidate = resolve(rootReal, ...relativePath.split("/"));
  // 逐级向上找到已存在的最近祖先：已存在的路径段必须落在工作区内，防止符号链接把写入
  // 目标劫持到工作区之外；尚不存在的段是全新创建的，无 symlink 风险。
  let existingAncestor = candidate;
  for (;;) {
    const real = await realpath(existingAncestor).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (real !== undefined) {
      if (!withinRoot(real)) throw new Error("写入文件路径必须位于当前工作区内");
      break;
    }
    const parent = resolve(existingAncestor, "..");
    if (existingAncestor === parent) break;
    existingAncestor = parent;
  }
  await mkdir(resolve(candidate, ".."), { recursive: true });
  // 目标若已存在，其自身 realpath 必须落在工作区内。
  const existingTarget = await realpath(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existingTarget && !withinRoot(existingTarget)) throw new Error("写入文件路径必须位于当前工作区内");
  await writeFile(candidate, content, "utf8");
  invalidateWorkspaceFileIndex();
  const info = await stat(candidate);
  const realRelativePath = safeRelativePath(rootReal, await realpath(candidate));
  if (!realRelativePath) throw new Error("写入文件路径必须位于当前工作区内");
  return { saved: true, size: info.size, relativePath: realRelativePath };
}

const ignoredWorkspaceEntries = new Set([
  "node_modules", ".git", ".svn", ".hg", ".next", ".nuxt", ".cache", ".turbo",
  "dist", "out", "build", "coverage", ".DS_Store", "Thumbs.db"
]);

export async function listWorkspaceDirectory(workspace: string, requestedPath?: string): Promise<WorkspaceDirectoryListing> {
  const requested = requestedPath?.trim() ?? "";
  // 词法包含校验后以工作区路径为界浏览：realpath 会把目录链接解析到工作区之外，
  // 但链接是用户放进工作区的入口，展开浏览不应被拒（写入类操作仍走 realpath 严格校验）。
  let realRelative = "";
  if (requested) {
    const probed = safeRelativePath(workspace, requested);
    if (!probed || isAbsolute(requested)) throw new Error("预览目录路径必须位于当前工作区内");
    realRelative = probed;
  }

  const root = resolve(workspace);
  const candidate = realRelative ? resolve(root, ...realRelative.split("/")) : root;
  const info = await stat(candidate);
  if (!info.isDirectory()) throw new Error("只能列出目录");

  const dirents = await readdir(candidate, { withFileTypes: true });
  const entries: WorkspaceDirectoryEntry[] = [];
  for (const dirent of dirents) {
    if (!dirent.name || ignoredWorkspaceEntries.has(dirent.name)) continue;
    // junction / 符号链接在 readdir 中报为 link 而非 directory：跟随一次 stat 判定
    // 是否目录链接（可展开），断链仍按文件展示。
    let kind: WorkspaceDirectoryEntry["kind"] = dirent.isDirectory() ? "directory" : "file";
    if (kind === "file" && dirent.isSymbolicLink()) {
      const followed = await stat(join(candidate, dirent.name)).catch(() => undefined);
      if (followed?.isDirectory()) kind = "directory";
    }
    const childRelative = realRelative ? `${realRelative}/${dirent.name}` : dirent.name;
    entries.push({ name: dirent.name, relativePath: childRelative, kind });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
  return { relativePath: realRelative, entries };
}

// @ 提及文件索引缓存：写入/新建/删除/重命名时置空，避免菜单里出现已删除的文件。
// 同一 workspace 只保留一份，且仅在工作区内文件变动时失效（Pi 会频繁编辑文件，
// 每次按键都全盘扫描大仓库太昂贵）。
let workspaceFileIndexCache: { workspace: string; root: string; version: number; entries: WorkspaceFileSearchEntry[] } | undefined;
let workspaceFileIndexInFlight: { workspace: string; version: number; promise: Promise<WorkspaceFileSearchEntry[]> } | undefined;
let workspaceFileIndexVersion = 0;

function invalidateWorkspaceFileIndex(): void {
  workspaceFileIndexVersion++;
  workspaceFileIndexCache = undefined;
  workspaceFileIndexInFlight = undefined;
}

const fileIndexScanLimit = 20000;

/**
 * 递归扫描工作区（跳过忽略目录与符号链接目录），返回文件+目录扁平索引。
 * 超过条目上限时停止扫描，避免在巨型仓库里卡死 @ 菜单；并发请求共享同一次在途扫描。
 */
async function collectWorkspaceFileIndex(workspace: string): Promise<WorkspaceFileSearchEntry[]> {
  if (workspaceFileIndexCache?.workspace === workspace && workspaceFileIndexCache.version === workspaceFileIndexVersion) {
    return workspaceFileIndexCache.entries;
  }
  if (workspaceFileIndexInFlight?.workspace === workspace && workspaceFileIndexInFlight.version === workspaceFileIndexVersion) {
    return workspaceFileIndexInFlight.promise;
  }
  const scanVersion = workspaceFileIndexVersion;
  const scanPromise = (async (): Promise<WorkspaceFileSearchEntry[]> => {
    const root = resolve(workspace);
    const entries: WorkspaceFileSearchEntry[] = [];
    const queue: string[] = [""];
    while (queue.length > 0 && entries.length < fileIndexScanLimit) {
      const current = queue.shift()!;
      const dirents = await readdir(current ? join(root, current) : root, { withFileTypes: true }).catch(() => []);
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const dirent of dirents) {
        if (!dirent.name || ignoredWorkspaceEntries.has(dirent.name)) continue;
        if (entries.length >= fileIndexScanLimit) break;
        const relativePath = current ? `${current}/${dirent.name}` : dirent.name;
        if (dirent.isDirectory()) {
          entries.push({ name: dirent.name, relativePath, kind: "directory" });
          queue.push(relativePath);
        } else {
          entries.push({ name: dirent.name, relativePath, kind: "file" });
        }
      }
    }
    if (workspaceFileIndexVersion === scanVersion) {
      workspaceFileIndexCache = { workspace, root, version: scanVersion, entries };
    }
    return entries;
  })().finally(() => {
    if (workspaceFileIndexInFlight?.promise === scanPromise) {
      workspaceFileIndexInFlight = undefined;
    }
  });
  workspaceFileIndexInFlight = { workspace, version: scanVersion, promise: scanPromise };
  return scanPromise;
}

/** @ 提及评分：basename 精确 < basename 前缀 < basename 包含 < 路径包含；同分路径短者优先。 */
function scoreWorkspaceFileMatch(entry: WorkspaceFileSearchEntry, queryLower: string): number | undefined {
  const nameLower = entry.name.toLowerCase();
  if (nameLower === queryLower) return 0;
  if (nameLower.startsWith(queryLower)) return 1;
  if (nameLower.includes(queryLower)) return 2;
  if (entry.relativePath.toLowerCase().includes(queryLower)) return 3;
  return undefined;
}

export async function searchWorkspaceFiles(workspace: string, query: string, limit = 30): Promise<WorkspaceFileSearchResult> {
  if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要搜索的工作区");
  const normalized = query.trim().replaceAll("\\", "/").replace(/^\/+/u, "");
  const entries = await collectWorkspaceFileIndex(workspace);
  if (!normalized) {
    // 空查询：浅层优先，目录在前，与文件树初印象一致。
    return { entries: entries.slice(0, limit) };
  }
  const queryLower = normalized.toLowerCase();
  const scored = entries
    .map((entry) => {
      const score = scoreWorkspaceFileMatch(entry, queryLower);
      return score === undefined ? undefined : { entry, score };
    })
    .filter((item): item is { entry: WorkspaceFileSearchEntry; score: number } => item !== undefined)
    .sort((a, b) => a.score - b.score
      || a.entry.relativePath.length - b.entry.relativePath.length
      || a.entry.relativePath.localeCompare(b.entry.relativePath));
  return { entries: scored.slice(0, limit).map((item) => item.entry) };
}

async function statOptional(path: string): Promise<import("node:fs").Stats | undefined> {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
}

/**
 * 新建类操作（目标尚不存在）的路径校验：返回工作区内目标的绝对路径。
 * 逐级向上找到已存在的最近祖先并校验其真实路径落在工作区内，防止符号链接
 * 把新建目标劫持到工作区之外；尚不存在的段是全新创建的，无 symlink 风险。
 */
async function resolveNewTarget(rootReal: string, relativePath: string): Promise<string> {
  const candidate = resolve(rootReal, ...relativePath.split("/"));
  let existingAncestor = candidate;
  for (;;) {
    const real = await realpath(existingAncestor).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    });
    if (real !== undefined) {
      if (real !== rootReal && !safeRelativePath(rootReal, real)) throw new Error("路径必须位于当前工作区内");
      return candidate;
    }
    const parent = resolve(existingAncestor, "..");
    if (existingAncestor === parent) break;
    existingAncestor = parent;
  }
  throw new Error("路径必须位于当前工作区内");
}

/** 校验已存在条目（或指向它的符号链接）的真实路径位于工作区内，返回其绝对路径。 */
async function resolveExistingTarget(rootReal: string, relativePath: string, action: string): Promise<string> {
  const candidate = resolve(rootReal, ...relativePath.split("/"));
  const candidateReal = await realpath(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (candidateReal === undefined) throw new Error("条目不存在或已被删除");
  if (candidateReal !== rootReal && !safeRelativePath(rootReal, candidateReal)) {
    // 目录链接（junction / 指向目录的符号链接）指向工作区外时放行：删除/重命名
    // 只作用于工作区内的链接节点，不触碰其目标。文件符号链接仍拒绝。
    const linkInfo = await lstat(candidate);
    const targetInfo = await stat(candidate).catch(() => undefined);
    const isDirectoryLink = linkInfo.isSymbolicLink() && targetInfo?.isDirectory() === true;
    if (!isDirectoryLink) throw new Error(`${action}路径必须位于当前工作区内`);
  }
  return candidate;
}

export async function createWorkspaceFile(workspace: string, requestedPath: string): Promise<WorkspaceEntryResult> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("新建文件路径必须位于当前工作区内");
  const rootReal = await realpath(resolve(workspace));
  const candidate = await resolveNewTarget(rootReal, relativePath);
  const existing = await statOptional(candidate);
  if (existing) throw new Error(`已存在同名条目：${basename(candidate)}`);
  await mkdir(resolve(candidate, ".."), { recursive: true });
  await writeFile(candidate, "", "utf8");
  invalidateWorkspaceFileIndex();
  const resolved = safeRelativePath(rootReal, await realpath(candidate));
  if (!resolved) throw new Error("新建文件路径必须位于当前工作区内");
  return { relativePath: resolved };
}

export async function createWorkspaceDirectory(workspace: string, requestedPath: string): Promise<WorkspaceEntryResult> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("新建文件夹路径必须位于当前工作区内");
  const rootReal = await realpath(resolve(workspace));
  const candidate = await resolveNewTarget(rootReal, relativePath);
  const existing = await statOptional(candidate);
  if (existing) throw new Error(`已存在同名条目：${basename(candidate)}`);
  await mkdir(candidate, { recursive: true });
  invalidateWorkspaceFileIndex();
  return { relativePath };
}

export async function deleteWorkspaceEntry(workspace: string, requestedPath: string): Promise<WorkspaceEntryResult> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("删除路径必须位于当前工作区内");
  const rootReal = await realpath(resolve(workspace));
  const candidate = await resolveExistingTarget(rootReal, relativePath, "删除");
  const info = await lstat(candidate);
  // 对符号链接本身删除（不跟随目标）；对真实目录递归删除其全部内容。
  await rm(candidate, { recursive: info.isDirectory(), force: false });
  invalidateWorkspaceFileIndex();
  return { relativePath };
}

export async function renameWorkspaceEntry(workspace: string, requestedPath: string, newName: string): Promise<WorkspaceEntryResult> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("重命名路径必须位于当前工作区内");
  const name = newName.trim();
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) throw new Error("名称无效");
  const rootReal = await realpath(resolve(workspace));
  const from = await resolveExistingTarget(rootReal, relativePath, "重命名");
  const to = resolve(from, "..", name);
  // Windows 大小写不敏感：仅大小写不同的重命名（README.md → readme.md）视为同一条目，放行。
  const sameEntry = process.platform === "win32" ? to.toLowerCase() === from.toLowerCase() : to === from;
  const existing = await statOptional(to);
  if (existing && !sameEntry) throw new Error(`已存在同名条目：${name}`);
  await rename(from, to);
  invalidateWorkspaceFileIndex();
  const parent = relativePath.split("/").slice(0, -1).join("/");
  return { relativePath: parent ? `${parent}/${name}` : name };
}

/** 文件树「在资源管理器中打开」的定位信息：绝对路径 + 条目形态（文件选中 / 目录进入）。 */
export interface WorkspaceEntryLocation {
  absolutePath: string;
  kind: "file" | "directory";
}

/**
 * 工作区目录是否真实存在且是目录（作品「继续开发」切工作区前的预检）。
 *
 * 为什么不在渲染端直接 `send(session.new)` 再读错误：主进程的报错文本只说了
 * 「工作区目录不存在」，不带路径，也区分不出是工作区失效还是助手已归档；
 * 而作品清单是跨工作区的，工作区被删/改名后作品会指向一个不存在的目录，
 * 这种失效必须能被准确报出来（含完整路径）。任何 IO 异常一律 false。
 */
export async function workspaceDirectoryExists(path: string): Promise<boolean> {
  if (typeof path !== "string" || !path.trim()) return false;
  const info = await stat(path).catch(() => undefined);
  return info?.isDirectory() === true;
}

/** 解析工作区条目（空路径 = 工作区根）为绝对路径并判定形态；不存在时抛错。 */
export async function resolveWorkspaceEntry(workspace: string, requestedPath?: string): Promise<WorkspaceEntryLocation> {
  if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
  const root = resolve(workspace);
  const requested = requestedPath?.trim();
  if (!requested || requested === ".") {
    const info = await stat(root).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error("工作区目录不存在或已被删除");
    return { absolutePath: root, kind: "directory" };
  }
  const relativePath = safeRelativePath(workspace, requested);
  if (!relativePath || isAbsolute(requested)) throw new Error("路径必须位于当前工作区内");
  const candidate = resolve(root, ...relativePath.split("/"));
  const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (info === undefined) throw new Error("文件不存在或已被删除");
  // 目录链接允许进入（与文件树浏览同策略）；文件自身逃逸工作区外的符号链接拒绝。
  if (info.isDirectory()) {
    if (info.isSymbolicLink()) {
      const rootReal = await realpath(root);
      if (!safeRelativePath(rootReal, await realpath(candidate))) throw new Error("路径必须位于当前工作区内");
    }
    return { absolutePath: candidate, kind: "directory" };
  }
  if (info.isFile() && !info.isSymbolicLink()) return { absolutePath: candidate, kind: "file" };
  const rootReal = await realpath(root);
  if (!safeRelativePath(rootReal, await realpath(candidate))) throw new Error("路径必须位于当前工作区内");
  return { absolutePath: candidate, kind: "file" };
}

/** 读取工作区可预览文件的原始字节（仅放行 previewFileMimeType 白名单且限制 32 MB）。 */
export async function readWorkspaceFileBytes(workspace: string, requestedPath: string, maxBytes = 32 * 1024 * 1024): Promise<Uint8Array> {
  const location = await resolveWorkspaceEntry(workspace, requestedPath);
  if (location.kind !== "file") throw new Error("只能预览普通文件");
  if (!previewFileMimeType(location.absolutePath)) throw new Error("该文件类型不支持字节读取");
  const info = await stat(location.absolutePath);
  if (!info.isFile()) throw new Error("只能预览普通文件");
  if (info.size > maxBytes) throw new Error(`文件超过 ${(maxBytes / 1024 / 1024).toFixed(0)} MB 轻预览上限，请改用外部应用打开`);
  const data = await readFile(location.absolutePath);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** 读取工作区普通文件的名称/相对路径/体积（文件树「添加到聊天」组装附件用）。 */
export async function statWorkspaceFile(workspace: string, requestedPath: string): Promise<WorkspaceFileStat> {
  const relativePath = safeRelativePath(workspace, requestedPath);
  if (!relativePath || isAbsolute(requestedPath)) throw new Error("附件路径必须位于当前工作区内");
  const root = resolve(workspace);
  const candidate = resolve(root, ...relativePath.split("/"));
  const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (info === undefined) throw new Error("文件不存在或已被删除");
  if (info.isSymbolicLink()) {
    const rootReal = await realpath(root);
    if (!safeRelativePath(rootReal, await realpath(candidate))) throw new Error("附件路径必须位于当前工作区内");
  }
  const finalInfo = await stat(candidate);
  if (!finalInfo.isFile()) throw new Error("只能添加普通文件");
  if (finalInfo.size > 20 * 1024 * 1024) throw new Error(`文件超过 20 MB 附件限制：${basename(candidate)}`);
  return { name: basename(candidate), relativePath, size: finalInfo.size };
}
