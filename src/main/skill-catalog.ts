import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, existsSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SkillSummary, SkillSummary as _SS } from "../shared/protocol.js";

/**
 * Self-built Skill discovery. Skills live as `SKILL.md` files (one per
 * directory) under four kinds of source dir, scanned in ascending precedence
 * (entry order wins on slug clash):
 *
 *   1. the shared cross-agent dir (`~/.agents/skills/`)
 *   2. the app's bundled skills (`<install dir>/resources/skills/`, dev:
 *      `<repo>/resources/skills/`) — shipped with the installer, read directly
 *   3. the user global dir (`<agentDir>/pidesktop-skills/`)
 *   4. the project dir (`<workspace>/.pidesktop-skills/`)
 *
 * Skill directories may be links (e.g. a Windows junction to an external git
 * checkout) — they are followed transparently so the linked repo can be
 * updated in place with git.
 * Each SKILL.md has a YAML-ish frontmatter (`name`, `description`). The agent
 * never imports these through Pi's skill loader — instead the runtime injects
 * an "available skills" list into the system prompt and the user invokes a
 * skill by asking the agent to `read` its file.
 */

export interface DiscoveredSkill {
  slug: string;
  name: string;
  description: string;
  filePath: string;
  scope: "global" | "group" | "project" | "bundled";
  /** 展示用的来源名（「随应用分发」/「用户资源」/「共享目录」/「当前分组」/「当前项目」）。 */
  source: string;
  /** 分组级 Skill 所属分组 id/名称（仅 scope === "group" 时填充）。 */
  groupId?: string;
  groupName?: string;
  /** frontmatter 声明 `disable-model-invocation: true` 时不注入系统提示，仅允许手动 `/skill:` 调用。 */
  disableModelInvocation?: boolean;
  /** 轻量质量提示（不阻断加载）。 */
  warnings?: string[];
  /** 同名 slug 覆盖了哪些低优先级来源（按由低到高记录）。 */
  overrides?: string[];
}

/** 一个待扫描的 skill 源目录：数组顺序 = 优先级由低到高（同名 slug 后者覆盖前者）。 */
export interface SkillSourceDir {
  dir: string;
  scope: DiscoveredSkill["scope"];
  source: string;
  groupId?: string;
  groupName?: string;
}

/** 五种来源的标准展示名与作用域。 */
export const SHARED_SKILL_SOURCE: Omit<SkillSourceDir, "dir"> = { scope: "global", source: "共享目录" };
export const BUNDLED_SKILL_SOURCE: Omit<SkillSourceDir, "dir"> = { scope: "bundled", source: "随应用分发" };
export const GLOBAL_SKILL_SOURCE: Omit<SkillSourceDir, "dir"> = { scope: "global", source: "用户资源" };
export const GROUP_SKILL_SOURCE: Omit<SkillSourceDir, "dir"> = { scope: "group", source: "当前分组" };
export const PROJECT_SKILL_SOURCE: Omit<SkillSourceDir, "dir"> = { scope: "project", source: "当前项目" };

/** 触发描述偏长的软告警阈值（字符数）；不影响加载，只在设置页提醒前缀开销。 */
export const SKILL_DESCRIPTION_WARN_CHARS = 500;

const FRONTMATTER_PATTERN = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const BLOCK_SCALAR_PATTERN = /^([>|])([+-]?\d*|\d*[+-]?)\s*(?:#.*)?$/u;
const FRONTMATTER_KEY_PATTERN = /^([A-Za-z0-9_-]+)\s*:(.*)$/u;

export interface ParsedSkillFrontmatter {
  name?: string;
  description?: string;
  disableModelInvocation?: boolean;
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\nrt])/gu, (_match, ch: string) => {
      if (ch === "n") return "\n";
      if (ch === "r") return "\r";
      if (ch === "t") return "\t";
      return ch;
    });
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/gu, "'");
  }
  return trimmed;
}

/** 解析 YAML 块标量（> / | / >- / |-）：剥离公共缩进并按折叠或保留换行还原文本。 */
function collectYamlBlockScalar(lines: readonly string[], startIndex: number, style: ">" | "|"): { value: string; nextIndex: number } {
  const collected: string[] = [];
  let index = startIndex;
  let baseIndent: number | undefined;
  while (index < lines.length) {
    const raw = lines[index]!;
    if (raw.trim() === "") {
      collected.push("");
      index += 1;
      continue;
    }
    const indentMatch = /^([ \t]+)/u.exec(raw);
    if (!indentMatch) break;
    const indent = indentMatch[1]!.length;
    if (baseIndent === undefined) baseIndent = indent;
    if (indent < baseIndent) break;
    collected.push(raw.slice(baseIndent));
    index += 1;
  }
  while (collected.length > 0 && collected[collected.length - 1] === "") collected.pop();
  while (collected.length > 0 && collected[0] === "") collected.shift();
  if (collected.length === 0) return { value: "", nextIndex: index };
  if (style === "|") {
    return { value: collected.join("\n").trim(), nextIndex: index };
  }
  // 折叠块（>）：段内连续非空行以空格拼接，空行保留段落换行。
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of collected) {
    if (line.trim() === "") {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
    } else {
      current.push(line.trim());
    }
  }
  if (current.length > 0) paragraphs.push(current.join(" "));
  return { value: paragraphs.join("\n").trim(), nextIndex: index };
}

/**
 * Parse the leading `---` frontmatter block.
 * - 自动剥离 UTF-8 BOM；
 * - 支持单行、双/单引号及 YAML 多行块标量（`>` / `|` / `>-` / `|-`）和缩进续行；
 * - 识别 `disable-model-invocation: true`（兼容 `disableModelInvocation`）。
 */
export function parseSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const match = FRONTMATTER_PATTERN.exec(content);
  if (!match?.[1]) return {};
  const result: ParsedSkillFrontmatter = {};
  const lines = match[1].split(/\r?\n/u);
  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index]!;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      index += 1;
      continue;
    }
    // 顶层键不能有前导缩进（缩进行归属于上一个多行字段或嵌套映射，例如 metadata）。
    if (/^[ \t]/u.test(rawLine)) {
      index += 1;
      continue;
    }
    const keyMatch = FRONTMATTER_KEY_PATTERN.exec(rawLine);
    if (!keyMatch) {
      index += 1;
      continue;
    }
    const key = keyMatch[1]!.toLowerCase();
    const rest = keyMatch[2]!.trim();
    const blockMatch = BLOCK_SCALAR_PATTERN.exec(rest);
    let value: string;
    if (blockMatch) {
      const style = blockMatch[1] as ">" | "|";
      const block = collectYamlBlockScalar(lines, index + 1, style);
      value = block.value;
      index = block.nextIndex;
    } else {
      const parts = rest ? [rest] : [];
      index += 1;
      // 支持 YAML 普通多行续写（例如 description 在下一行缩进续写）。
      if (key === "description" || key === "name") {
        while (index < lines.length) {
          const next = lines[index]!;
          if (!next.trim()) break;
          if (!/^[ \t]+/u.test(next)) break;
          if (next.trim().startsWith("#")) {
            index += 1;
            continue;
          }
          parts.push(next.trim());
          index += 1;
        }
      }
      value = unquoteScalar(parts.join(" "));
    }
    if (key === "name" && value) result.name = value;
    else if (key === "description" && value) result.description = value;
    else if ((key === "disable-model-invocation" || key === "disablemodelinvocation") && value.toLowerCase() === "true") {
      result.disableModelInvocation = true;
    }
  }
  return result;
}

export function skillIdFromPath(filePath: string): string {
  return `skill:${createHash("sha256").update(filePath.replaceAll("\\", "/").toLowerCase()).digest("hex").slice(0, 20)}`;
}

function readSkillFile(filePath: string): { name: string; description: string; disableModelInvocation: boolean; warnings: string[] } | undefined {
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  const hasFrontmatter = FRONTMATTER_PATTERN.test(content);
  const frontmatter = parseSkillFrontmatter(content);
  const slug = basename(dirname(filePath));
  const description = frontmatter.description?.trim() || "";
  const disableModelInvocation = frontmatter.disableModelInvocation === true;
  const warnings: string[] = [];
  if (!hasFrontmatter) {
    warnings.push("缺少 YAML frontmatter（请在文件顶部用 --- 声明 name 和 description）");
  } else if (!description && !disableModelInvocation) {
    warnings.push("缺少 description，模型无法按需自动触发（仅支持手动 /skill: 调用）");
  }
  if (description.length > SKILL_DESCRIPTION_WARN_CHARS) {
    warnings.push(`description 偏长（${description.length} 字，建议控制在 ${SKILL_DESCRIPTION_WARN_CHARS} 字以内），会持续占用每轮系统提示前缀`);
  }
  return {
    name: frontmatter.name?.trim() || slug,
    description,
    disableModelInvocation,
    warnings
  };
}

function scanSkillDir(source: SkillSourceDir): DiscoveredSkill[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(source.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills: DiscoveredSkill[] = [];
  for (const entry of entries) {
    // Directory links (Windows junctions report as symlinks in readdir) let a
    // skill live in an external git checkout; the SKILL.md existence check
    // below filters out file links and dead targets.
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillFile = join(source.dir, entry.name, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const parsed = readSkillFile(skillFile);
    if (!parsed) continue;
    skills.push({
      slug: entry.name,
      name: parsed.name,
      description: parsed.description,
      filePath: skillFile,
      scope: source.scope,
      source: source.source,
      ...(source.groupId ? { groupId: source.groupId } : {}),
      ...(source.groupName ? { groupName: source.groupName } : {}),
      disableModelInvocation: parsed.disableModelInvocation,
      ...(parsed.warnings.length > 0 ? { warnings: parsed.warnings } : {})
    });
  }
  return skills;
}

/**
 * Discover skills from an ordered source list. Sources are scanned in order
 * and later entries OVERWRITE earlier ones on a slug clash, so callers pass
 * them from lowest to highest precedence — typically
 * `[shared ~/.agents/skills, bundled app skills, user global, project]`.
 */
export function discoverSkills(sources: readonly SkillSourceDir[]): DiscoveredSkill[] {
  const merged = new Map<string, DiscoveredSkill>();
  for (const source of sources) {
    if (!source.dir) continue;
    for (const skill of scanSkillDir(source)) {
      const previous = merged.get(skill.slug);
      if (previous) {
        const overridden = [...(previous.overrides ?? []), previous.source].filter(
          (item, index, arr) => arr.indexOf(item) === index
        );
        merged.set(skill.slug, { ...skill, overrides: overridden });
      } else {
        merged.set(skill.slug, skill);
      }
    }
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export interface SkillState {
  disabled: string[];
}

function readSkillState(statePath: string): SkillState {
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { disabled?: unknown }).disabled)) {
      const disabled = (parsed as { disabled: unknown[] }).disabled.filter((item): item is string => typeof item === "string");
      return { disabled };
    }
  } catch {
    // missing/corrupt state file → treat as nothing disabled
  }
  return { disabled: [] };
}

function writeSkillState(statePath: string, state: SkillState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tempPath, statePath);
}

export function isSkillDisabled(statePath: string, skillId: string): boolean {
  return readSkillState(statePath).disabled.includes(skillId);
}

export function setSkillEnabled(statePath: string, skillId: string, enabled: boolean): void {
  const state = readSkillState(statePath);
  const set = new Set(state.disabled);
  if (enabled) set.delete(skillId);
  else set.add(skillId);
  writeSkillState(statePath, { disabled: [...set] });
}

/** Map discovered skills to protocol summaries, applying the global disabled state. */
export function toSkillSummaries(skills: DiscoveredSkill[], disabledIds: Set<string>): SkillSummary[] {
  return skills.map((skill) => {
    const id = skillIdFromPath(skill.filePath);
    return {
      id,
      slug: skill.slug,
      name: skill.name,
      description: skill.description || "无描述",
      source: skill.source,
      scope: skill.scope,
      ...(skill.groupId ? { groupId: skill.groupId } : {}),
      ...(skill.groupName ? { groupName: skill.groupName } : {}),
      filePath: skill.filePath,
      defaultEnabled: true,
      enabled: !disabledIds.has(id),
      toggleable: true,
      disableModelInvocation: skill.disableModelInvocation === true,
      ...(skill.warnings?.length ? { warnings: skill.warnings } : {}),
      ...(skill.overrides?.length ? { overrides: skill.overrides } : {})
    } satisfies _SS;
  });
}

/**
 * Build the system-prompt block listing active skills so the model can invoke
 * them. Pass only the skills that are enabled for the current agent (global
 * state + agent overrides already applied). Skills with
 * `disableModelInvocation: true` are omitted from the model prompt (they stay
 * available for explicit `/skill:<name>` invocation).
 */
export function buildSkillsSystemPromptBlock(skills: SkillSummary[]): string | undefined {
  const autoSkills = skills.filter((skill) => !skill.disableModelInvocation);
  if (autoSkills.length === 0) return undefined;
  const lines = autoSkills.map((skill) => `- /skill:${skill.name} — ${skill.description}${skill.filePath ? ` (file: ${skill.filePath})` : ""}`);
  return ["以下 Skill 可用，需要时先用 read 工具读取对应 SKILL.md 再按其中说明执行：", ...lines].join("\n");
}
