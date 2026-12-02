import { File, FileArchive, FileCode2, FileSpreadsheet, FileText, Film, Globe2, Image as ImageIcon, Music, Presentation, Workflow } from "lucide-react";
import type { ReactNode } from "react";

export type FileVisualKind =
  | "word"
  | "excel"
  | "ppt"
  | "pdf"
  | "image"
  | "markdown"
  | "html"
  | "drawio"
  | "code"
  | "archive"
  | "video"
  | "audio"
  | "file";

const WORD_EXTS = new Set([".doc", ".docx"]);
const EXCEL_EXTS = new Set([".xls", ".xlsx", ".csv", ".tsv"]);
const PPT_EXTS = new Set([".ppt", ".pptx"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".ico", ".svg"]);
const MARKDOWN_EXTS = new Set([".md", ".markdown", ".mdx"]);
const HTML_EXTS = new Set([".html", ".htm"]);
const CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".less", ".json", ".jsonc",
  ".py", ".go", ".rs", ".java", ".kt", ".kts", ".c", ".cc", ".cpp", ".h", ".hpp", ".cs",
  ".php", ".rb", ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd", ".sql", ".xml", ".yaml",
  ".yml", ".toml", ".ini", ".env", ".vue", ".svelte", ".graphql", ".gql"
]);
const ARCHIVE_EXTS = new Set([".zip", ".tar", ".gz", ".tgz", ".7z", ".rar"]);
const VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".ogv", ".mov", ".avi", ".mkv"]);
const AUDIO_EXTS = new Set([".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".flac", ".opus"]);

/** 按路径扩展名归纳文件视觉类别，供交付产物卡片、预览标签与文件树共用。 */
export function fileVisualKind(pathOrName: string): FileVisualKind {
  const clean = pathOrName.trim();
  const base = clean.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  if (base === "dockerfile" || base === "makefile") return "code";
  if (base.endsWith(".drawio") || base.endsWith(".drawio.xml")) return "drawio";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "file";
  const ext = base.slice(dot);
  if (WORD_EXTS.has(ext)) return "word";
  if (EXCEL_EXTS.has(ext)) return "excel";
  if (PPT_EXTS.has(ext)) return "ppt";
  if (ext === ".pdf") return "pdf";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (HTML_EXTS.has(ext)) return "html";
  if (CODE_EXTS.has(ext)) return "code";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return "file";
}

/** 提取大写的简短格式标签（如 DOCX / XLSX / PDF），无扩展名返回 undefined。 */
export function fileExtensionBadge(pathOrName: string): string | undefined {
  const base = pathOrName.trim().split(/[\\/]/u).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1).toUpperCase();
  return ext.length <= 8 ? ext : undefined;
}

export function FileTypeIcon({ path, size = 15, tile = false }: { path: string; size?: number; tile?: boolean }): ReactNode {
  const kind = fileVisualKind(path);
  let glyph: ReactNode;
  switch (kind) {
    case "word":
      glyph = <FileText size={size} />;
      break;
    case "excel":
      glyph = <FileSpreadsheet size={size} />;
      break;
    case "ppt":
      glyph = <Presentation size={size} />;
      break;
    case "pdf":
      glyph = <FileText size={size} />;
      break;
    case "image":
      glyph = <ImageIcon size={size} />;
      break;
    case "markdown":
      glyph = <FileText size={size} />;
      break;
    case "html":
      glyph = <Globe2 size={size} />;
      break;
    case "drawio":
      glyph = <Workflow size={size} />;
      break;
    case "code":
      glyph = <FileCode2 size={size} />;
      break;
    case "archive":
      glyph = <FileArchive size={size} />;
      break;
    case "video":
      glyph = <Film size={size} />;
      break;
    case "audio":
      glyph = <Music size={size} />;
      break;
    default:
      glyph = <File size={size} />;
      break;
  }
  if (tile) {
    return <span className={`file-type-tile file-type-${kind}`} aria-hidden="true">{glyph}</span>;
  }
  return <span className={`file-type-glyph file-type-${kind}`} aria-hidden="true">{glyph}</span>;
}
