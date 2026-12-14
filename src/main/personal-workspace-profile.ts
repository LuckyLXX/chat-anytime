import { closeSync, openSync, readdirSync, readSync, statSync, type Dirent, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { peekProjectMemoryTitles } from "./memory-store.js";
import { normalizePersonalWorkspaceKey } from "../shared/personal.js";

/**
 * L1 确定性工作区静态画像探测（个人总控派单智能 Phase 1）。
 *
 * 性能与安全约束：
 * - 只读顶层清单与说明文档前缀（≤ 2 KB，package.json 至多读 8 KB 以便解析依赖/workspaces）；
 * - 无清单目录按顶层 + 一级子目录后缀统计（上限 500 个文件）；
 * - 内存缓存采用「指纹 + TTL」：TTL 内直接命中，TTL 后仅做 stat 校验指纹，未变则续期不重读内容；
 * - 全量 30 个工作区冷探测目标 < 50 ms，无需持久化。
 */

export type WorkspaceKind = "code" | "docs" | "assets" | "unknown";

export interface WorkspaceProfile {
  stack: string[];
  kind: WorkspaceKind;
  lead?: string;
  rule?: string;
  memoryTitles: string[];
}

export interface WorkspaceProfileFs {
  readdirSync: (path: string, options: { withFileTypes: true }) => Dirent[];
  statSync: (path: string) => Pick<Stats, "mtimeMs" | "size" | "isDirectory">;
  readPrefixUtf8: (path: string, maxBytes: number) => string | undefined;
}

export interface ProbeWorkspaceOptions {
  now?: number;
  ttlMs?: number;
  bypassCache?: boolean;
  /** 可选覆盖文件系统操作（主要用于单测拦截内容读取以验证指纹缓存）。 */
  fs?: Partial<WorkspaceProfileFs>;
  /** 可选覆盖项目记忆标题读取（单测隔离用）。 */
  peekMemoryTitles?: (workspace: string, limit: number) => string[];
}

const DEFAULT_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 128;
const TEXT_PREFIX_BYTES = 2_048;
const PACKAGE_JSON_MAX_BYTES = 8_192;
const MAX_SCAN_FILES = 500;
const MAX_LEAD_CHARS = 60;
const MAX_RULE_CHARS = 40;
const MAX_RENDER_CHARS = 200;

const IGNORED_SUBDIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pidesktop",
  ".next",
  ".nuxt",
  ".cache",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv"
]);

const DOC_EXTS = new Set([".md", ".mdx", ".txt", ".docx", ".doc", ".rst"]);
const ASSET_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
  ".tif",
  ".tiff",
  ".psd",
  ".fig",
  ".drawio"
]);

const RULE_KEYWORD_RE = /(?:必须|禁止|绝不|\bmust\b|\bnever\b)/iu;

const FRAMEWORK_RULES: ReadonlyArray<{ dep: string; label: string }> = [
  { dep: "electron", label: "Electron" },
  { dep: "next", label: "Next" },
  { dep: "react", label: "React" },
  { dep: "vue", label: "Vue" },
  { dep: "vite", label: "Vite" }
];

interface CachedProfileEntry {
  profile: WorkspaceProfile;
  fingerprint: string;
  expiresAt: number;
}

const profileCache = new Map<string, CachedProfileEntry>();

export function clearWorkspaceProfileCache(): void {
  profileCache.clear();
}

function defaultReadPrefixUtf8(filePath: string, maxBytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buffer, 0, maxBytes, 0);
    return bytesRead > 0 ? buffer.toString("utf8", 0, bytesRead) : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function defaultFs(): WorkspaceProfileFs {
  return {
    readdirSync: (path, options) => readdirSync(path, options),
    statSync: (path) => statSync(path),
    readPrefixUtf8: defaultReadPrefixUtf8
  };
}

function clipText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function cleanMarkdownLine(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/\*\*/gu, "")
    .replace(/__/gu, "")
    .replace(/`/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function isBadgeOrHtmlLine(line: string): boolean {
  if (/^!\[/u.test(line) || /^\[!\[/u.test(line)) return true;
  if (/^<\/?(?:p|div|img|a|br|h[1-6]|center|picture|source|table|tr|td|details|summary)\b/iu.test(line)) return true;
  if (/^\|?[-:\s|]+\|?$/u.test(line) && line.includes("-")) return true;
  return false;
}

/** 从 AGENTS.md / CLAUDE.md 前缀中提取首个有效定位句与第一条硬约束列表项。 */
function extractAgentDocHints(content: string): { lead?: string; rule?: string } {
  const lines = content.split(/\r?\n/u);
  let lead: string | undefined;
  let rule: string | undefined;
  let inFrontmatter = false;
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---" || trimmed === "...") inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("<!--") || /^[-*_]{3,}$/u.test(trimmed)) {
      continue;
    }

    const listMatch = /^(?:[-*+]|\d+\.)\s+(.+)$/u.exec(trimmed);
    if (listMatch) {
      const cleanedItem = cleanMarkdownLine(listMatch[1]!);
      if (!rule && cleanedItem.length >= 4 && RULE_KEYWORD_RE.test(cleanedItem)) {
        rule = clipText(cleanedItem, MAX_RULE_CHARS);
      }
      if (!lead && cleanedItem.length >= 6 && !isBadgeOrHtmlLine(cleanedItem)) {
        lead = clipText(cleanedItem, MAX_LEAD_CHARS);
      }
      if (lead && rule) break;
      continue;
    }

    const quoteStripped = trimmed.replace(/^>+\s*/u, "").trim();
    if (!quoteStripped || isBadgeOrHtmlLine(quoteStripped)) continue;
    const cleaned = cleanMarkdownLine(quoteStripped);
    if (!lead && cleaned.length >= 6) {
      lead = clipText(cleaned, MAX_LEAD_CHARS);
    }
    if (lead && rule) break;
  }

  return {
    ...(lead ? { lead } : {}),
    ...(rule ? { rule } : {})
  };
}

/** 从 README.md 前缀中提取首个有效段落（跳过标题、徽章与 HTML 块）。 */
function extractReadmeLead(content: string): string | undefined {
  const lines = content.split(/\r?\n/u);
  let inFrontmatter = false;
  let inCodeFence = false;
  const para: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---" || trimmed === "...") inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) {
      if (para.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith("<!--") || /^[-*_]{3,}$/u.test(trimmed) || isBadgeOrHtmlLine(trimmed)) {
      if (para.length > 0) break;
      continue;
    }
    const stripped = trimmed.replace(/^>+\s*/u, "").replace(/^(?:[-*+]|\d+\.)\s+/u, "").trim();
    if (!stripped || isBadgeOrHtmlLine(stripped)) continue;
    const cleaned = cleanMarkdownLine(stripped);
    if (cleaned) para.push(cleaned);
    if (para.join(" ").length >= MAX_LEAD_CHARS) break;
  }

  const joined = para.join(" ").trim();
  return joined.length >= 4 ? clipText(joined, MAX_LEAD_CHARS) : undefined;
}

function extractTomlSectionDescription(content: string, sectionName: string): string | undefined {
  const lines = content.split(/\r?\n/u);
  let inSection = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sectionMatch = /^\[([^\]]+)\]/u.exec(line);
    if (sectionMatch) {
      inSection = sectionMatch[1]!.trim() === sectionName;
      continue;
    }
    if (!inSection) continue;
    const descMatch = /^description\s*=\s*(?:"([^"]*)"|'([^']*)')/u.exec(line);
    if (descMatch) {
      const val = (descMatch[1] ?? descMatch[2] ?? "").trim();
      if (val) return clipText(val, MAX_LEAD_CHARS);
    }
  }
  return undefined;
}

function extractXmlDescription(content: string): string | undefined {
  const match = /<description>([\s\S]*?)<\/description>/iu.exec(content);
  if (!match) return undefined;
  const val = match[1]!.replace(/<[^>]+>/gu, " ").trim();
  return val ? clipText(val, MAX_LEAD_CHARS) : undefined;
}

function extractJson5Description(content: string): string | undefined {
  const match = /["']?description["']?\s*:\s*(?:"([^"]*)"|'([^']*)')/u.exec(content);
  if (!match) return undefined;
  const val = (match[1] ?? match[2] ?? "").trim();
  return val ? clipText(val, MAX_LEAD_CHARS) : undefined;
}

function inspectPackageJson(content: string): { frameworks: string[]; hasWorkspaces: boolean; description?: string } {
  const frameworks: string[] = [];
  let hasWorkspaces = false;
  let description: string | undefined;

  try {
    const parsed = JSON.parse(content) as {
      description?: unknown;
      workspaces?: unknown;
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
      peerDependencies?: Record<string, unknown>;
    };
    if (typeof parsed.description === "string" && parsed.description.trim()) {
      description = clipText(parsed.description, MAX_LEAD_CHARS);
    }
    if (Array.isArray(parsed.workspaces) && parsed.workspaces.length > 0) {
      hasWorkspaces = true;
    } else if (parsed.workspaces && typeof parsed.workspaces === "object") {
      hasWorkspaces = true;
    }
    const depKeys = new Set<string>([
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
      ...Object.keys(parsed.peerDependencies ?? {})
    ]);
    for (const rule of FRAMEWORK_RULES) {
      if (depKeys.has(rule.dep)) {
        frameworks.push(rule.label);
        if (frameworks.length >= 2) break;
      }
    }
    return { frameworks, hasWorkspaces, ...(description ? { description } : {}) };
  } catch {
    // package.json 超过前缀上限时降级正则抽取
    const descMatch = /"description"\s*:\s*"([^"]+)"/u.exec(content);
    if (descMatch?.[1]?.trim()) description = clipText(descMatch[1], MAX_LEAD_CHARS);
    if (/"workspaces"\s*:/u.test(content)) hasWorkspaces = true;
    for (const rule of FRAMEWORK_RULES) {
      const re = new RegExp(`"${rule.dep}"\\s*:`, "u");
      if (re.test(content)) {
        frameworks.push(rule.label);
        if (frameworks.length >= 2) break;
      }
    }
    return { frameworks, hasWorkspaces, ...(description ? { description } : {}) };
  }
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function classifyByExtensions(workspacePath: string, topEntries: Dirent[], io: WorkspaceProfileFs): WorkspaceKind {
  let scanned = 0;
  let docsCount = 0;
  let assetsCount = 0;

  const countFile = (name: string): void => {
    const ext = fileExtension(name);
    if (!ext) return;
    scanned += 1;
    if (DOC_EXTS.has(ext)) docsCount += 1;
    else if (ASSET_EXTS.has(ext)) assetsCount += 1;
  };

  for (const entry of topEntries) {
    if (scanned >= MAX_SCAN_FILES) break;
    if (entry.isFile()) {
      countFile(entry.name);
    }
  }

  for (const entry of topEntries) {
    if (scanned >= MAX_SCAN_FILES) break;
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || IGNORED_SUBDIRS.has(entry.name)) continue;
    let subEntries: Dirent[];
    try {
      subEntries = io.readdirSync(join(workspacePath, entry.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sub of subEntries) {
      if (scanned >= MAX_SCAN_FILES) break;
      if (sub.isFile()) countFile(sub.name);
    }
  }

  if (scanned === 0) return "unknown";
  if (docsCount > 0 && docsCount * 2 >= scanned) return "docs";
  if (assetsCount > 0 && assetsCount * 2 >= scanned) return "assets";
  return "unknown";
}

function findEntryCaseInsensitive(entries: Dirent[], targetLower: string): string | undefined {
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === targetLower) return entry.name;
  }
  return undefined;
}

/** 根据顶层目录项和被探测文件的 mtime:size 拼接缓存指纹（纯 stat，不读内容）。 */
function computeFingerprint(
  workspacePath: string,
  topEntries: Dirent[],
  probedFiles: readonly string[],
  io: WorkspaceProfileFs
): string {
  const parts: string[] = [];
  const names = topEntries.map((e) => `${e.isDirectory() ? "d:" : "f:"}${e.name}`).sort();
  parts.push(`top=${names.join(",")}`);
  for (const name of probedFiles) {
    try {
      const st = io.statSync(join(workspacePath, name));
      parts.push(`${name}:${Math.floor(st.mtimeMs)}:${st.size}`);
    } catch {
      parts.push(`${name}:missing`);
    }
  }
  try {
    const memStat = io.statSync(join(workspacePath, ".pidesktop", "memory.db"));
    parts.push(`mem:${Math.floor(memStat.mtimeMs)}:${memStat.size}`);
  } catch {
    parts.push("mem:none");
  }
  return parts.join("|");
}

function selectProbedFileNames(topEntries: Dirent[]): string[] {
  const candidates = [
    "agents.md",
    "claude.md",
    "readme.md",
    "package.json",
    "pnpm-workspace.yaml",
    "turbo.json",
    "lerna.json",
    "pyproject.toml",
    "requirements.txt",
    "setup.py",
    "cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "oh-package.json5",
    "build-profile.json5"
  ];
  const found: string[] = [];
  for (const lower of candidates) {
    const actual = findEntryCaseInsensitive(topEntries, lower);
    if (actual) found.push(actual);
  }
  for (const entry of topEntries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if ((lower.endsWith(".sln") || lower.endsWith(".csproj")) && !found.includes(entry.name)) {
      found.push(entry.name);
    }
  }
  return found.sort();
}

/**
 * 探测工作区 L1 静态画像（带指纹 + TTL 内存缓存）。
 */
export function probeWorkspaceProfile(
  workspacePath: string,
  options: ProbeWorkspaceOptions = {}
): WorkspaceProfile {
  const resolved = resolve(workspacePath);
  const key = normalizePersonalWorkspaceKey(resolved);
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const io: WorkspaceProfileFs = { ...defaultFs(), ...options.fs };
  const readMemoryTitles = options.peekMemoryTitles ?? peekProjectMemoryTitles;

  const cached = !options.bypassCache ? profileCache.get(key) : undefined;
  if (cached && cached.expiresAt > now) {
    return cached.profile;
  }

  let topEntries: Dirent[];
  try {
    topEntries = io.readdirSync(resolved, { withFileTypes: true });
  } catch {
    return { stack: [], kind: "unknown", memoryTitles: [] };
  }

  const probedFiles = selectProbedFileNames(topEntries);
  const fingerprint = computeFingerprint(resolved, topEntries, probedFiles, io);
  if (cached && cached.fingerprint === fingerprint) {
    cached.expiresAt = now + ttlMs;
    return cached.profile;
  }

  const stack: string[] = [];
  const pushStack = (tag: string): void => {
    if (!stack.includes(tag)) stack.push(tag);
  };
  let isCode = false;
  let isMonorepo = false;
  let manifestLead: string | undefined;

  const hasFile = (lower: string): string | undefined => findEntryCaseInsensitive(topEntries, lower);

  // 1) Node / JS / TS
  const pkgName = hasFile("package.json");
  if (pkgName) {
    isCode = true;
    const pkgRaw = io.readPrefixUtf8(join(resolved, pkgName), PACKAGE_JSON_MAX_BYTES);
    if (pkgRaw) {
      const info = inspectPackageJson(pkgRaw);
      if (info.frameworks.length > 0) {
        for (const fw of info.frameworks) pushStack(fw);
      } else {
        pushStack("Node");
      }
      if (info.hasWorkspaces) isMonorepo = true;
      if (info.description) manifestLead = info.description;
    } else {
      pushStack("Node");
    }
  }

  if (hasFile("pnpm-workspace.yaml") || hasFile("turbo.json") || hasFile("lerna.json")) {
    isMonorepo = true;
    isCode = true;
  }

  // 2) Python
  const pyprojectName = hasFile("pyproject.toml");
  if (pyprojectName || hasFile("requirements.txt") || hasFile("setup.py")) {
    isCode = true;
    pushStack("Python");
    if (pyprojectName && !manifestLead) {
      const raw = io.readPrefixUtf8(join(resolved, pyprojectName), TEXT_PREFIX_BYTES);
      if (raw) {
        manifestLead = extractTomlSectionDescription(raw, "project")
          ?? extractTomlSectionDescription(raw, "tool.poetry");
      }
    }
  }

  // 3) Rust
  const cargoName = hasFile("cargo.toml");
  if (cargoName) {
    isCode = true;
    pushStack("Rust");
    if (!manifestLead) {
      const raw = io.readPrefixUtf8(join(resolved, cargoName), TEXT_PREFIX_BYTES);
      if (raw) manifestLead = extractTomlSectionDescription(raw, "package");
    }
  }

  // 4) Go
  if (hasFile("go.mod")) {
    isCode = true;
    pushStack("Go");
  }

  // 5) Java / Kotlin
  const pomName = hasFile("pom.xml");
  if (pomName || hasFile("build.gradle") || hasFile("build.gradle.kts")) {
    isCode = true;
    pushStack("Java/Kotlin");
    if (pomName && !manifestLead) {
      const raw = io.readPrefixUtf8(join(resolved, pomName), TEXT_PREFIX_BYTES);
      if (raw) manifestLead = extractXmlDescription(raw);
    }
  }

  // 6) HarmonyOS
  const ohPkgName = hasFile("oh-package.json5");
  if (ohPkgName || hasFile("build-profile.json5")) {
    isCode = true;
    pushStack("HarmonyOS");
    if (ohPkgName && !manifestLead) {
      const raw = io.readPrefixUtf8(join(resolved, ohPkgName), TEXT_PREFIX_BYTES);
      if (raw) manifestLead = extractJson5Description(raw);
    }
  }

  // 7) .NET
  if (topEntries.some((entry) => entry.isFile() && /\.(?:sln|csproj)$/iu.test(entry.name))) {
    isCode = true;
    pushStack(".NET");
  }

  if (isMonorepo) pushStack("monorepo");

  let kind: WorkspaceKind;
  if (isCode) {
    kind = "code";
  } else {
    kind = classifyByExtensions(resolved, topEntries, io);
    if (kind === "docs") pushStack("文档库");
    else if (kind === "assets") pushStack("素材库");
  }

  // 一句话定位优先级：AGENTS.md / CLAUDE.md → 清单 description → README.md
  let agentLead: string | undefined;
  let rule: string | undefined;
  const agentDocName = hasFile("agents.md") ?? hasFile("claude.md");
  if (agentDocName) {
    const raw = io.readPrefixUtf8(join(resolved, agentDocName), TEXT_PREFIX_BYTES);
    if (raw) {
      const hints = extractAgentDocHints(raw);
      agentLead = hints.lead;
      rule = hints.rule;
    }
  }

  let lead = agentLead ?? manifestLead;
  if (!lead) {
    const readmeName = hasFile("readme.md");
    if (readmeName) {
      const raw = io.readPrefixUtf8(join(resolved, readmeName), TEXT_PREFIX_BYTES);
      if (raw) lead = extractReadmeLead(raw);
    }
  }

  const memoryTitles = readMemoryTitles(resolved, 3)
    .map((title) => clipText(title, 26))
    .filter(Boolean)
    .slice(0, 3);

  const profile: WorkspaceProfile = {
    stack,
    kind,
    ...(lead ? { lead } : {}),
    ...(rule ? { rule } : {}),
    memoryTitles
  };

  if (!options.bypassCache) {
    if (profileCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = profileCache.keys().next().value;
      if (oldestKey !== undefined) profileCache.delete(oldestKey);
    }
    profileCache.set(key, { profile, fingerprint, expiresAt: now + ttlMs });
  }

  return profile;
}

function formatStackLabel(stack: readonly string[]): string {
  if (stack.length === 0) return "";
  const hasMonorepo = stack.includes("monorepo");
  const primary = stack.filter((tag) => tag !== "monorepo");
  if (primary.length === 0) return "monorepo";
  const head = primary.join("+");
  return hasMonorepo ? `${head}·monorepo` : head;
}

/** 渲染完整工作区画像（≤ 200 字，供展开视图与 `inspectWorkspaceSummary` 使用）。 */
export function renderWorkspaceProfile(profile: WorkspaceProfile, maxLen = MAX_RENDER_CHARS): string | undefined {
  const parts: string[] = [];
  const stackLabel = formatStackLabel(profile.stack);
  if (stackLabel) parts.push(stackLabel);
  if (profile.lead) parts.push(profile.lead);
  if (profile.rule) parts.push(`约束:${profile.rule}`);
  if (profile.memoryTitles.length > 0) parts.push(`记忆:${profile.memoryTitles.join("/")}`);
  if (parts.length === 0) return undefined;
  return clipText(parts.join("｜"), maxLen);
}

/** 渲染精简工作区画像（仅技术栈 + 一句话，供精简视图单行使用）。 */
export function renderCompactWorkspaceProfile(profile: WorkspaceProfile, maxLen = 42): string | undefined {
  const parts: string[] = [];
  const stackLabel = formatStackLabel(profile.stack.filter((tag) => tag !== "monorepo"));
  if (stackLabel) parts.push(stackLabel);
  if (profile.lead) parts.push(profile.lead);
  if (parts.length === 0) return undefined;
  return clipText(parts.join("｜"), maxLen);
}
