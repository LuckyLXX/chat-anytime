// Skill capability cluster extracted from pi-runtime.ts: path resolution,
// discovery, per-agent filtering, and the executable skill prompt. All
// functions are pure over their inputs — pi-runtime keeps the discovered
// catalog as module state and calls these with explicit arguments.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentProfile, SkillSummary } from "../shared/protocol.js";
import { buildSkillPrompt } from "./skill-prompt.js";
import { BUNDLED_SKILL_SOURCE, GLOBAL_SKILL_SOURCE, GROUP_SKILL_SOURCE, PROJECT_SKILL_SOURCE, SHARED_SKILL_SOURCE, discoverSkills, isSkillDisabled, skillIdFromPath, toSkillSummaries, type DiscoveredSkill, type SkillSourceDir } from "./skill-catalog.js";

export interface SkillGroupSource {
  id: string;
  name: string;
  dir: string;
  /** true = 分组级会话，跳过 project 源，避免与分组自身重复。 */
  isGroupHome?: boolean;
}

export interface SkillPaths {
  /** 按优先级**由低到高**的扫描源（同名 slug 后者覆盖前者）。 */
  dirs: SkillSourceDir[];
  statePath: string;
}

/**
 * Five skill sources, lowest precedence first:
 * shared `~/.agents/skills` → bundled app skills → user global `<agentDir>/pidesktop-skills`
 * → group `<agentDir>/pidesktop-groups/<groupId>/.pidesktop-skills` (when workspace belongs to a group)
 * → project `<workspace>/.pidesktop-skills` (when single-workspace session).
 */
export function skillPathsFor(
  workspace: string | undefined,
  agentDir: string,
  bundledDir?: string,
  group?: SkillGroupSource
): SkillPaths {
  const dirs: SkillSourceDir[] = [
    { dir: join(homedir(), ".agents", "skills"), ...SHARED_SKILL_SOURCE },
    ...(bundledDir ? [{ dir: bundledDir, ...BUNDLED_SKILL_SOURCE }] : []),
    { dir: join(agentDir, "pidesktop-skills"), ...GLOBAL_SKILL_SOURCE },
    ...(group
      ? [{
          dir: group.dir,
          ...GROUP_SKILL_SOURCE,
          source: group.name ? `分组 · ${group.name}` : GROUP_SKILL_SOURCE.source,
          groupId: group.id,
          groupName: group.name
        }]
      : []),
    ...(workspace && !group?.isGroupHome ? [{ dir: resolve(workspace, ".pidesktop-skills"), ...PROJECT_SKILL_SOURCE }] : [])
  ];
  return { dirs, statePath: join(agentDir, "pidesktop-skill-state.json") };
}

/** Scan skill sources and apply the persisted enable/disable state. */
export function scanSkills(paths: SkillPaths): { discovered: DiscoveredSkill[]; summaries: SkillSummary[] } {
  const discovered = discoverSkills(paths.dirs);
  const disabled = new Set<string>();
  for (const skill of discovered) {
    const id = skillIdFromPath(skill.filePath);
    if (isSkillDisabled(paths.statePath, id)) disabled.add(id);
  }
  return { discovered, summaries: toSkillSummaries(discovered, disabled) };
}

export const COMPUTER_USE_SKILL_SLUG = "computer-use";

export interface ActiveSkillsOptions {
  /**
   * 是否包含内置 `computer-use` 技能。
   * 设为 false 时从静态技能目录中剔除它（由会话级 `computerMode` 经 `createComputerSkillExtension` 动态联动披露），
   * 让未开电脑控制模式的普通会话零前缀开销且不误触发。缺省 true（保持旧调用方与设置清单语义不变）。
   */
  includeComputerSkill?: boolean;
}

/** Skills active for the current agent (global state + per-agent overrides). */
export function activeSkillsFor(
  summaries: readonly SkillSummary[],
  agent: AgentProfile | undefined,
  options?: ActiveSkillsOptions
): SkillSummary[] {
  const includeComputer = options?.includeComputerSkill !== false;
  return summaries.filter((skill) => {
    if (!skill.enabled) return false;
    if (!includeComputer && skill.slug === COMPUTER_USE_SKILL_SLUG) return false;
    const override = agent?.skillOverrides?.[skill.id];
    return override !== false;
  });
}

/** Resolve the active `computer-use` skill summary for an agent (respecting global toggle and per-agent override). */
export function findActiveComputerSkill(
  summaries: readonly SkillSummary[],
  agent: AgentProfile | undefined
): SkillSummary | undefined {
  return activeSkillsFor(summaries, agent, { includeComputerSkill: true }).find(
    (skill) => skill.slug === COMPUTER_USE_SKILL_SLUG
  );
}

/**
 * 总控 `listAgents()` 专用：按助手绑定的工作区加载 Skill 摘要（带同轮缓存）。
 * 绑定目录存在且非总控主目录时优先按绑定目录加载，使总控能看见该助手的项目级 Skill；
 * 缺绑定或读取失败时静默回落到总控主目录基线清单。
 */
export function resolveSkillsForWorkspace(
  boundWorkspace: string | undefined,
  homeDir: string,
  loadWorkspaceSkills: (workspace: string) => readonly SkillSummary[],
  cache: Map<string, readonly SkillSummary[]>
): readonly SkillSummary[] {
  const homeKey = normalizePathForCompare(homeDir);
  const readCached = (dir: string, key: string): readonly SkillSummary[] | undefined => {
    const existing = cache.get(key);
    if (existing) return existing;
    try {
      const loaded = loadWorkspaceSkills(dir);
      cache.set(key, loaded);
      return loaded;
    } catch {
      return undefined;
    }
  };
  const homeSkills = readCached(homeDir, homeKey) ?? [];
  const trimmed = boundWorkspace?.trim();
  if (!trimmed) return homeSkills;
  const boundKey = normalizePathForCompare(trimmed);
  if (boundKey === homeKey) return homeSkills;
  return readCached(resolve(trimmed), boundKey) ?? homeSkills;
}

/**
 * 汇总设置页展示用的「全工作区可见 Skill」清单：
 * 1. 先保留当前工作区全量技能（其中 `scope === "project"` 补标 `workspacePath`）；
 * 2. 再补充其它已知工作区（助手绑定目录、最近工作区、总控路由、自动化任务等）的
 *    项目级 Skill（跳过不含 `.pidesktop-skills` 的目录，零多余 I/O；按 `id` 去重）。
 * 不改变调用方的 `activeSkills` 数组，保证 `/` 菜单与当前会话上下文仍严格隔离。
 */
export function collectAllKnownSkills(
  activeSkills: readonly SkillSummary[],
  activeWorkspace: string | undefined,
  extraWorkspaces: readonly (string | undefined)[],
  loadWorkspaceSkills: (workspace: string) => readonly SkillSummary[],
  hasProjectSkillsDir: (workspace: string) => boolean = (ws) => existsSync(resolve(ws, ".pidesktop-skills")),
  extraGroups?: readonly { id: string; name: string; skillsDir: string; load: () => readonly SkillSummary[] }[]
): SkillSummary[] {
  const resolvedActive = activeWorkspace?.trim() ? resolve(activeWorkspace.trim()) : undefined;
  const activeKey = resolvedActive ? normalizePathForCompare(resolvedActive) : undefined;
  const result: SkillSummary[] = activeSkills.map((skill) => (
    skill.scope === "project" && resolvedActive && !skill.workspacePath
      ? { ...skill, workspacePath: resolvedActive }
      : skill
  ));
  const seenSkillIds = new Set(result.map((skill) => skill.id));
  const seenWorkspaces = new Set<string>(activeKey ? [activeKey] : []);

  const extraGroupSkills: SkillSummary[] = [];
  for (const group of extraGroups ?? []) {
    if (!existsSync(group.skillsDir)) continue;
    let loaded: readonly SkillSummary[];
    try {
      loaded = group.load();
    } catch {
      continue;
    }
    for (const skill of loaded) {
      if (skill.scope !== "group" || seenSkillIds.has(skill.id)) continue;
      seenSkillIds.add(skill.id);
      extraGroupSkills.push({ ...skill, groupId: skill.groupId ?? group.id, groupName: skill.groupName ?? group.name });
    }
  }
  extraGroupSkills.sort((left, right) => (
    (left.groupName ?? "").localeCompare(right.groupName ?? "")
    || left.name.localeCompare(right.name)
  ));

  const extraProjectSkills: SkillSummary[] = [];
  for (const raw of extraWorkspaces) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const resolved = resolve(trimmed);
    const key = normalizePathForCompare(resolved);
    if (seenWorkspaces.has(key)) continue;
    seenWorkspaces.add(key);
    if (!hasProjectSkillsDir(resolved)) continue;
    let loaded: readonly SkillSummary[];
    try {
      loaded = loadWorkspaceSkills(resolved);
    } catch {
      continue;
    }
    for (const skill of loaded) {
      if (skill.scope !== "project" || seenSkillIds.has(skill.id)) continue;
      seenSkillIds.add(skill.id);
      extraProjectSkills.push({ ...skill, workspacePath: resolved });
    }
  }

  extraProjectSkills.sort((left, right) => (
    (left.workspacePath ?? "").localeCompare(right.workspacePath ?? "")
    || left.name.localeCompare(right.name)
  ));
  return [...result, ...extraGroupSkills, ...extraProjectSkills];
}

const MAX_INLINE_SKILL_CHARS = 64_000;

function readInlineSkillContent(skill: DiscoveredSkill): string {
  let raw: string;
  try {
    raw = readFileSync(skill.filePath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`读取 Skill「${skill.name}」失败：${message}`);
  }
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_INLINE_SKILL_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_INLINE_SKILL_CHARS)}\n…（Skill 正文过长，已截断至前 ${MAX_INLINE_SKILL_CHARS} 字符）`;
}

/**
 * Prompt that steers the model to read the SKILL.md and follow it.
 * - 当会话启用了 `read` 工具时，保持轻量指令让模型按需调用 `read` 读取文件（字节与历史版本一致）；
 * - 当会话未启用 `read`（如 Personal 总控或显式关闭 `read` 的轻助手）时，由运行时直接内联
 *   已发现的 `SKILL.md` 正文，并提示涉及本地文件/脚本时连同 `skillName` 派发给专业助手，
 *   不再以「未启用 read 工具」硬阻断 `/skill` 调用。
 * 返回片段（不含展示 marker）供多调用合并复用；单调用经 buildRuntimeSkillPrompt
 * 包上 marker，聊天气泡只展示技能徽标与用户原文。
 */
export function buildRuntimeSkillBody(discovered: readonly DiscoveredSkill[], name: string, instructions: string | undefined, hasReadTool: boolean): { name: string; instructions: string; body: string } {
  const skill = discovered.find((item) => item.name === name || item.slug === name);
  if (!skill) throw new Error(`未找到 Skill：${name}`);
  const userInstructions = instructions?.trim() ?? "";
  const body = hasReadTool
    ? [
        `使用 Skill「${skill.name}」完成任务。`,
        `首先调用 read 工具读取 Skill 文件：${skill.filePath}`,
        "完整阅读后遵循其中的说明；其中的相对路径均以该 Skill 文件所在目录为基准。",
        userInstructions ? `用户要求：\n${userInstructions}` : undefined
      ].filter(Boolean).join("\n\n")
    : [
        `使用 Skill「${skill.name}」完成任务。`,
        `当前助手未启用本地 read 工具，已直接附带 Skill 文件（${skill.filePath}）的完整说明；请完整阅读并遵循其中的要求（其中的相对路径均以该 Skill 文件所在目录为基准）。若其中步骤需要读取目录内参考文件/脚本或执行本地代码、文件与命令，且你支持后台派发（如 task_dispatch），请连同 skillName="${skill.slug}" 派发给对应工作区的专业助手执行。`,
        `<skill_content path="${skill.filePath}">\n${readInlineSkillContent(skill)}\n</skill_content>`,
        userInstructions ? `用户要求：\n${userInstructions}` : undefined
      ].filter(Boolean).join("\n\n");
  return { name: skill.name, instructions: userInstructions, body };
}

export function buildRuntimeSkillPrompt(discovered: readonly DiscoveredSkill[], name: string, instructions: string | undefined, hasReadTool: boolean): string {
  const resolved = buildRuntimeSkillBody(discovered, name, instructions, hasReadTool);
  return buildSkillPrompt(resolved.name, resolved.instructions, resolved.body);
}

function normalizePathForCompare(target: string): string {
  return resolve(target).replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

/**
 * 判断一次 write / edit 工具调用是否修改了用户全局或当前项目 Skill 目录下的文件。
 * 命中后 utility 在 tool_execution_end 自动刷新技能清单（不重建会话、不破 KV 缓存），
 * 让 AI 刚写完的 Skill 立即出现在 `/` 菜单与设置页。
 */
export function detectSkillMutationScope(
  toolName: string,
  args: unknown,
  workspaceDir: string | undefined,
  agentDir: string
): "global" | "project" | undefined {
  if (toolName !== "write" && toolName !== "edit") return undefined;
  const rawPath = args && typeof args === "object" && typeof (args as { path?: unknown }).path === "string"
    ? (args as { path: string }).path.trim()
    : "";
  if (!rawPath) return undefined;
  const resolved = workspaceDir ? resolve(workspaceDir, rawPath) : resolve(rawPath);
  const normalized = normalizePathForCompare(resolved);
  const globalRoot = normalizePathForCompare(join(agentDir, "pidesktop-skills"));
  if (normalized.startsWith(`${globalRoot}/`)) return "global";
  if (workspaceDir) {
    const projectRoot = normalizePathForCompare(join(workspaceDir, ".pidesktop-skills"));
    if (normalized.startsWith(`${projectRoot}/`)) return "project";
  }
  return undefined;
}
