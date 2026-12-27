import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { WorkspaceGroup, WorkspaceGroupDraft } from "../shared/protocol.js";
import {
  normalizeWorkspaceGroupPathKey,
  normalizeWorkspaceGroups,
  validateWorkspaceGroupDraft
} from "../shared/workspace-groups.js";

/**
 * 工作区分组持久化存储与组级目录布局（`<agentDir>/pidesktop-workspace-groups.json`
 * + `<agentDir>/pidesktop-groups/<groupId>/`）。
 *
 * 目录布局：
 *   <agentDir>/pidesktop-groups/<groupId>/
 *     workspace/                 分组级会话真实 cwd（确保存在）
 *     memory.db                  组级长期记忆库（SQLite v5）
 *     .pidesktop-skills/         组级 Skills
 *     .pidesktop-commands/       组级自定义命令
 *     .pidesktop-subagents.json  组级自定义子智能体
 *     .pidesktop-hooks.json      组级 Hooks
 *     .mcp.json                  组级 MCP Servers
 */

interface WorkspaceGroupsFile {
  version: 1;
  groups: WorkspaceGroup[];
}

export function workspaceGroupsFilePath(agentDir: string): string {
  return join(agentDir, "pidesktop-workspace-groups.json");
}

export function workspaceGroupRootDir(agentDir: string, groupId: string): string {
  return join(agentDir, "pidesktop-groups", groupId);
}

export function workspaceGroupHomeDir(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), "workspace");
}

export function workspaceGroupMemoryDbPath(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), "memory.db");
}

export function workspaceGroupSkillsDir(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), ".pidesktop-skills");
}

export function workspaceGroupCommandsDir(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), ".pidesktop-commands");
}

export function workspaceGroupSubagentsPath(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), ".pidesktop-subagents.json");
}

export function workspaceGroupHooksPath(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), ".pidesktop-hooks.json");
}

export function workspaceGroupMcpPath(agentDir: string, groupId: string): string {
  return join(workspaceGroupRootDir(agentDir, groupId), ".mcp.json");
}

/** 确保分组级会话专用主目录存在并返回其绝对路径。 */
export function ensureWorkspaceGroupHomeDir(agentDir: string, groupId: string): string {
  const dir = resolve(workspaceGroupHomeDir(agentDir, groupId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 读取已持久化的分组列表；文件缺失或损坏时安全回落为空数组。 */
export function loadWorkspaceGroups(filePath: string): WorkspaceGroup[] {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { groups?: unknown }).groups)) {
      return normalizeWorkspaceGroups((parsed as { groups: unknown[] }).groups).map((group) => ({
        ...group,
        workspaces: group.workspaces.map((ws) => resolve(ws))
      }));
    }
  } catch {
    // 缺失或损坏时从空开始
  }
  return [];
}

/** 原子写入分组列表（剥离运行时派生字段 `homeWorkspace`）。 */
export function writeWorkspaceGroups(filePath: string, groups: readonly WorkspaceGroup[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const persisted: WorkspaceGroup[] = groups.map(({ homeWorkspace: _home, ...rest }) => ({
    ...rest,
    workspaces: rest.workspaces.map((ws) => resolve(ws))
  }));
  const payload: WorkspaceGroupsFile = { version: 1, groups: persisted };
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

/** 给内存中的分组列表补充运行时派生字段 `homeWorkspace`，供快照与路径匹配共用。 */
export function annotateWorkspaceGroups(groups: readonly WorkspaceGroup[], agentDir: string): WorkspaceGroup[] {
  return groups.map((group) => ({
    ...group,
    homeWorkspace: resolve(workspaceGroupHomeDir(agentDir, group.id))
  }));
}

function generateGroupId(): string {
  return `grp_${randomBytes(4).toString("hex")}`;
}

/**
 * 新增或更新分组（不可变）：
 * - 强制单归属：新分配给当前组的成员工作区，自动从其他分组中移除；
 * - 拒绝将任何分组的 `homeWorkspace` 本身当作普通成员加进 `workspaces`；
 * - 同名校验（大小写不敏感，避免总控路由歧义）。
 */
export function saveWorkspaceGroup(
  groups: readonly WorkspaceGroup[],
  draft: WorkspaceGroupDraft,
  options: { now?: number; agentDir?: string } = {}
): { groups: WorkspaceGroup[]; saved: WorkspaceGroup; created: boolean } {
  const now = options.now ?? Date.now();
  const validated = validateWorkspaceGroupDraft(draft);
  const existing = validated.id ? groups.find((item) => item.id === validated.id) : undefined;
  const nameKey = validated.name.toLowerCase();
  const duplicateName = groups.find((item) => item.id !== existing?.id && item.name.toLowerCase() === nameKey);
  if (duplicateName) {
    throw new Error(`已存在同名分组「${duplicateName.name}」，请换一个名称`);
  }

  const groupHomeKeys = new Set<string>();
  for (const item of groups) {
    if (item.homeWorkspace) groupHomeKeys.add(normalizeWorkspaceGroupPathKey(item.homeWorkspace));
    if (options.agentDir) groupHomeKeys.add(normalizeWorkspaceGroupPathKey(workspaceGroupHomeDir(options.agentDir, item.id)));
  }
  const resolvedWorkspaces = validated.workspaces
    .map((ws) => resolve(ws))
    .filter((ws) => !groupHomeKeys.has(normalizeWorkspaceGroupPathKey(ws)));

  const id = existing?.id ?? validated.id ?? generateGroupId();
  const claimedKeys = new Set(resolvedWorkspaces.map((ws) => normalizeWorkspaceGroupPathKey(ws)));

  const saved: WorkspaceGroup = {
    id,
    name: validated.name,
    aliases: validated.aliases,
    ...(validated.note ? { note: validated.note } : {}),
    workspaces: resolvedWorkspaces,
    ...(validated.defaultAgentId ? { defaultAgentId: validated.defaultAgentId } : {}),
    ...(validated.accessMode ? { accessMode: validated.accessMode } : {}),
    ...(validated.worktreeIsolation ? { worktreeIsolation: true } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(options.agentDir
      ? { homeWorkspace: resolve(workspaceGroupHomeDir(options.agentDir, id)) }
      : existing?.homeWorkspace
        ? { homeWorkspace: existing.homeWorkspace }
        : {})
  };

  // 从其余分组剥离被迁入的新成员，严格维持单归属。
  const cleanedOthers = groups
    .filter((item) => item.id !== id)
    .map((item) => {
      const remaining = item.workspaces.filter((ws) => !claimedKeys.has(normalizeWorkspaceGroupPathKey(ws)));
      return remaining.length === item.workspaces.length ? item : { ...item, workspaces: remaining, updatedAt: now };
    });

  const next = existing
    ? groups.map((item) => (item.id === id ? saved : cleanedOthers.find((other) => other.id === item.id) ?? item))
    : [...cleanedOthers, saved];

  return { groups: next, saved, created: !existing };
}

/** 非破坏性删除分组：只解除逻辑分组注册，不动本地代码目录、单仓会话或单仓记忆。 */
export function deleteWorkspaceGroup(
  groups: readonly WorkspaceGroup[],
  groupId: string
): { groups: WorkspaceGroup[]; removed?: WorkspaceGroup } {
  const removed = groups.find((item) => item.id === groupId);
  if (!removed) return { groups: [...groups] };
  return { groups: groups.filter((item) => item.id !== groupId), removed };
}

/** 将单个工作区快速归入指定分组，或传 undefined 移出为未分组（严格单归属）。 */
export function assignWorkspaceToGroup(
  groups: readonly WorkspaceGroup[],
  workspacePath: string,
  targetGroupId: string | undefined,
  options: { now?: number } = {}
): WorkspaceGroup[] {
  const clean = workspacePath.trim();
  if (!clean) throw new Error("工作区路径不能为空");
  const resolved = resolve(clean);
  const key = normalizeWorkspaceGroupPathKey(resolved);
  const now = options.now ?? Date.now();
  if (targetGroupId && !groups.some((item) => item.id === targetGroupId)) {
    throw new Error(`找不到目标分组：${targetGroupId}`);
  }
  return groups.map((item) => {
    const hasMember = item.workspaces.some((ws) => normalizeWorkspaceGroupPathKey(ws) === key);
    if (item.id === targetGroupId) {
      if (hasMember) return item;
      return { ...item, workspaces: [...item.workspaces, resolved], updatedAt: now };
    }
    if (!hasMember) return item;
    return {
      ...item,
      workspaces: item.workspaces.filter((ws) => normalizeWorkspaceGroupPathKey(ws) !== key),
      updatedAt: now
    };
  });
}

/**
 * 构建会话创建时冻结的分组拓扑上下文块（仅归属分组时注入，未分组返回 undefined 零开销）。
 * 严守前缀缓存纪律：会话创建时冻结一次，会话内永不改写。
 */
export function buildGroupContextPromptBlock(input: {
  group: WorkspaceGroup;
  workspace: string;
  isGroupHome: boolean;
}): string {
  const { group, workspace, isGroupHome } = input;
  const selfKey = normalizeWorkspaceGroupPathKey(workspace);
  const lines: string[] = [];
  if (isGroupHome) {
    lines.push(`【工作区分组：${group.name}（分组级会话）】`);
    lines.push(
      `本会话面向分组「${group.name}」整体协作，组内所有成员工作区均在允许的工作区边界内（共享分组记忆、技能/命令/子智能体/钩子/MCP）。`
      + `当前会话目录用于存放组级草稿与笔记；操作具体成员仓库时，文件工具请直接传绝对路径，终端命令请 \`cd\` 或 \`git -C\` 到目标仓库执行。`
    );
    if (group.workspaces.length === 0) {
      lines.push("成员工作区：暂未添加成员工作区。");
    } else {
      lines.push(`组内成员工作区（${group.workspaces.length} 个）：`);
      for (const member of group.workspaces) {
        lines.push(`- ${basename(member) || member}：${member}`);
      }
    }
  } else {
    const siblings = group.workspaces.filter((member) => normalizeWorkspaceGroupPathKey(member) !== selfKey);
    lines.push(`【工作区分组：${group.name}】`);
    lines.push(
      `当前主工作区属于分组「${group.name}」：同组共享分组记忆、技能/命令/子智能体/钩子/MCP，且同组全部成员工作区均在允许的工作区边界内（读写同组兄弟仓库可直接传绝对路径）。`
    );
    if (siblings.length > 0) {
      lines.push(`同组其他成员工作区（${siblings.length} 个）：`);
      for (const member of siblings) {
        lines.push(`- ${basename(member) || member}：${member}`);
      }
    }
  }
  if (group.note?.trim()) {
    lines.push(`分组架构说明与约定：${group.note.trim()}`);
  }
  return lines.join("\n");
}
