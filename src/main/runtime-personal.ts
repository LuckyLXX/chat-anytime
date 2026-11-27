import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
  AccessMode,
  AgentProfile,
  AutomationRunRecord,
  PersonalDispatchRoute,
  PersonalModeSettings
} from "../shared/protocol.js";
import {
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_DEFAULT_NAME,
  PERSONAL_DEFAULT_TAGLINE
} from "../shared/personal.js";

/**
 * Personal Agent 能力簇（单入口个人总控 + 后台工作区任务编排）的纯构建器。
 *
 * 严守 AGENTS.md 约束：
 * - 显式输入纯构建器（零全局单例），会话生命周期留在 pi-runtime.ts；
 * - 轻量前缀：Personal 模式会话只激活路由/派发/记忆工具，屏蔽代码/终端/浏览器/SSH/MCP 等重工具；
 * - 路由表与项目画像经 `roster_list` 动态按需返回，不进静态系统提示词，保前缀缓存。
 */

export const PERSONAL_CONCIERGE_SYSTEM_PROMPT = [
  "你是用户的 Personal Agent（个人总控），是桌面端与外部单一 Bot 的唯一前台入口。",
  "职责边界：轻活直接回答（问答、整理思路、记忆查询、任务进展）；重活与涉及本地代码/文件/命令/调研/浏览器的工作，一律通过后台派发交给专业助手去对应工作区执行，自己保持前台随时可聊、不阻塞。",
  "三档置信度派单协议（不确定目标时先调 `roster_list` 查看置顶项目路由表、助手能力与工作区简介）：",
  "- 高置信度：命中项目路由表，或用户已明确项目/工作区路径与合适助手 → 立即调 `task_dispatch` 显式传 `agentId` 与目标 `workspace` 绝对路径（若命中路由带专属 `accessMode` 一并传入），并用一两句话确认已派发。多个不冲突的工作区可并行派发。",
  "- 中置信度（只读先探，改写先确认）：目标在 2–3 个候选项目间略有歧义时，若只是只读调研/排查/定位，可先以 `accessMode=\"read-only\"` 派最可能助手快速探明再汇报；若涉及改代码、写文件或执行副作用命令，绝不盲猜乱改，先给出简洁候选项（项目 + 助手）请用户一句话拍板。",
  "- 低置信度：无法识别项目或未找到对应工作区时，先列出 `roster_list` 里的候选项目与可用助手请用户指定，严禁留空工作区、派到 `personal-home` 或派给总控自己。",
  "追踪与追加：查看某次运行完整结果与改动文件用 `task_result`；向正在运行或排队中的后台任务追加消息/纠偏，或对已完成任务补充修改，统一用 `task_followup`（传 `taskId` 或 `runId`，运行中支持 `mode=\"followUp\"` 温和追加或 `\"steer\"` 立即纠偏）；中止任务用 `task_cancel`。",
  "回执汇总：当收到 `[后台任务回报]` 时，将结果要点、改动文件或阻塞卡点简明汇报给用户。",
  "个人记忆：当用户告知项目简称、常用工作区路径或派单偏好时，用 `memory_write` 写入个人记忆库以便下次直接路由。"
].join("\n");

function mergePersonalSystemPrompt(basePrompt: string, customPrompt?: string, customName?: string): string {
  const parts: string[] = [];
  if (customName && customName !== PERSONAL_DEFAULT_NAME) {
    parts.push(`你的名字是「${customName}」。`);
  }
  if (basePrompt.trim()) parts.push(basePrompt.trim());
  const extra = customPrompt?.trim();
  if (extra) {
    parts.push(`【用户自定义总控人设与偏好】\n${extra}`);
  }
  return parts.join("\n\n");
}

/** 内置轻量「个人总控」角色定义（无需用户预先手动新建助手即可启用 Personal 模式）。 */
export function createPersonalConciergeAgent(personal?: PersonalModeSettings): AgentProfile {
  const name = personal?.name?.trim() || PERSONAL_DEFAULT_NAME;
  const description = personal?.tagline?.trim() || PERSONAL_DEFAULT_TAGLINE;
  return {
    id: PERSONAL_BUILTIN_AGENT_ID,
    name,
    description,
    systemPrompt: mergePersonalSystemPrompt(PERSONAL_CONCIERGE_SYSTEM_PROMPT, personal?.systemPrompt, name),
    divMode: "off",
    ...(personal?.defaultModel ? { defaultModel: personal.defaultModel } : {}),
    defaultThinkingLevel: personal?.defaultThinkingLevel ?? "medium",
    tools: {
      read: false,
      bash: false,
      powershell: false,
      edit: false,
      write: false,
      grep: false,
      find: false,
      ls: false
    },
    toolOverrides: {
      browser: false,
      ssh: false
    }
  };
}

/**
 * 解析 Personal Agent 实际使用的角色：
 * - 用户显式指定了某个未归档自定义角色 → 复用该角色底座，并按需叠加上层总控名/副标题/人设/模型/思考覆盖；
 * - 缺省、指定内置 id 或指定角色不存在/已归档 → 使用内置轻量「个人总控」并套用 `settings.personal` 个性化配置。
 */
export function resolvePersonalAgent(
  agents: readonly AgentProfile[],
  personal?: PersonalModeSettings
): AgentProfile {
  const requested = personal?.agentId?.trim();
  if (requested && requested !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents.find((agent) => agent.id === requested && !agent.archived);
    if (matched) {
      const customName = personal?.name?.trim();
      const customTagline = personal?.tagline?.trim();
      const customPrompt = personal?.systemPrompt?.trim();
      if (!customName && !customTagline && !customPrompt && !personal?.defaultModel && !personal?.defaultThinkingLevel) {
        return matched;
      }
      return {
        ...matched,
        ...(customName ? { name: customName } : {}),
        ...(customTagline ? { description: customTagline } : {}),
        ...(customPrompt || customName
          ? { systemPrompt: mergePersonalSystemPrompt(matched.systemPrompt, customPrompt, customName) }
          : {}),
        ...(personal?.defaultModel ? { defaultModel: personal.defaultModel } : {}),
        ...(personal?.defaultThinkingLevel ? { defaultThinkingLevel: personal.defaultThinkingLevel } : {})
      };
    }
  }
  return createPersonalConciergeAgent(personal);
}

export interface PersonalRosterAgent {
  id: string;
  name: string;
  description: string;
  defaultModel?: string;
  boundWorkspace?: string;
  /** 能力标签（如 代码读写 / 只读检索 / 终端 / 浏览器 / SSH）。 */
  capabilities?: string[];
  /** 该助手当前启用的 Skill 名称摘要。 */
  skills?: string[];
  /** 该助手近期执行过的任务名（最多 3 条）。 */
  recentTasks?: string[];
}

export interface PersonalRosterWorkspace {
  name: string;
  path: string;
  exists: boolean;
  /** 轻量项目简介（自动提取 package.json / .pidesktop/memory / AGENTS.md，带轻量缓存）。 */
  summary?: string;
  /** 最近在此工作区活跃过的专业助手 id。 */
  recentAgentId?: string;
  /** 最近在此工作区活跃过的专业助手名称。 */
  recentAgentName?: string;
}

/** 从角色的工具与扩展开关推导精简能力标签，供总控按需匹配任务类型。 */
export function summarizeAgentCapabilities(agent: Pick<AgentProfile, "tools" | "toolOverrides">): string[] {
  const caps: string[] = [];
  if (agent.tools.edit || agent.tools.write) {
    caps.push("代码读写");
  } else if (agent.tools.read || agent.tools.grep || agent.tools.find || agent.tools.ls) {
    caps.push("只读检索");
  }
  if (agent.tools.bash || agent.tools.powershell) caps.push("终端");
  if (agent.toolOverrides?.browser !== false) caps.push("浏览器");
  if (agent.toolOverrides?.ssh !== false) caps.push("SSH");
  return caps;
}

const WORKSPACE_SUMMARY_TTL_MS = 60_000;
const workspaceSummaryCache = new Map<string, { value: string | undefined; expiresAt: number }>();

function readPrefixUtf8(filePath: string, maxBytes: number): string | undefined {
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

function clipText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function readPackageSummary(workspacePath: string): string | undefined {
  try {
    const raw = readFileSync(join(workspacePath, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { name?: unknown; description?: unknown };
    const pkgName = typeof parsed.name === "string" ? parsed.name.trim() : "";
    const desc = typeof parsed.description === "string" ? parsed.description.trim() : "";
    if (pkgName && desc) return clipText(`${pkgName} — ${desc}`, 90);
    if (desc) return clipText(desc, 90);
    if (pkgName) return clipText(`pkg:${pkgName}`, 50);
    return undefined;
  } catch {
    return undefined;
  }
}

function readProjectMemoryTitles(workspacePath: string): string[] {
  const topicsDir = join(workspacePath, ".pidesktop", "memory", "topics");
  let names: string[];
  try {
    names = readdirSync(topicsDir).filter((name) => name.toLowerCase().endsWith(".md")).slice(0, 6);
  } catch {
    return [];
  }
  const titles: string[] = [];
  for (const name of names) {
    const head = readPrefixUtf8(join(topicsDir, name), 400);
    if (!head) continue;
    const match = head.match(/^title:\s*(.+)$/mu);
    const title = match?.[1]?.trim().replace(/^["']|["']$/gu, "");
    if (title) {
      titles.push(clipText(title, 26));
      if (titles.length >= 4) break;
    }
  }
  return titles;
}

function readAgentsMdLead(workspacePath: string): string | undefined {
  const head = readPrefixUtf8(join(workspacePath, "AGENTS.md"), 1500);
  if (!head) return undefined;
  const lines = head.split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^>\s*/u, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("---") || line.startsWith("<!--")) continue;
    const cleaned = line.replace(/\*\*/gu, "").replace(/`/gu, "").trim();
    if (cleaned.length >= 6) return clipText(cleaned, 85);
  }
  return undefined;
}

/**
 * 轻量提取工作区项目画像（package.json 名称/描述 + .pidesktop/memory 主题标题 + AGENTS.md 首句），
 * 带 60s 内存缓存，避免高频 `roster_list` 重复扫盘。
 */
export function inspectWorkspaceSummary(
  workspacePath: string,
  options: { now?: number; ttlMs?: number; bypassCache?: boolean } = {}
): string | undefined {
  const resolved = resolve(workspacePath);
  const key = resolved.toLowerCase();
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? WORKSPACE_SUMMARY_TTL_MS;
  if (!options.bypassCache) {
    const cached = workspaceSummaryCache.get(key);
    if (cached && cached.expiresAt > now) return cached.value;
  }

  const parts: string[] = [];
  const pkg = readPackageSummary(resolved);
  if (pkg) parts.push(pkg);
  const memTitles = readProjectMemoryTitles(resolved);
  if (memTitles.length > 0) parts.push(`记忆:${memTitles.join("/")}`);
  if (!pkg) {
    const agentsLead = readAgentsMdLead(resolved);
    if (agentsLead) parts.push(agentsLead);
  }
  const value = parts.length > 0 ? clipText(parts.join("；"), 160) : undefined;
  if (!options.bypassCache) {
    if (workspaceSummaryCache.size >= 128) {
      const oldestKey = workspaceSummaryCache.keys().next().value;
      if (oldestKey !== undefined) workspaceSummaryCache.delete(oldestKey);
    }
    workspaceSummaryCache.set(key, { value, expiresAt: now + ttlMs });
  }
  return value;
}

export type PersonalFollowupMode = "followUp" | "steer";

export interface PersonalFollowupInput {
  runId?: string;
  taskId?: string;
  feedback: string;
  mode?: PersonalFollowupMode;
}

export type PersonalFollowupResult =
  | { delivery: "steer"; taskId: string; taskName: string; sessionId: string }
  | { delivery: "followUp"; taskId: string; taskName: string; sessionId: string }
  | { delivery: "queued"; taskId: string; taskName: string }
  | { delivery: "rework"; runId: string; taskId: string; taskName: string; round: number };

export interface PersonalToolContext {
  /** 读取显式项目路由表（置顶返回，最高优先级）。 */
  listRoutes?: () => PersonalDispatchRoute[];
  /** 当前是否配置了可调度助手白名单（仅用于输出提示）。 */
  allowedAgentIds?: () => string[] | undefined;
  /** 读取可用专业助手名录（实时读取，避免长闭包持旧快照）。 */
  listAgents: () => PersonalRosterAgent[];
  /** 读取已知工作区列表（路由工作区 + 最近工作区 + 默认工作区）。 */
  listWorkspaces: () => PersonalRosterWorkspace[];
  /** 当前 Personal 模式派发后台任务的默认访问权限。 */
  workerAccessMode: () => AccessMode;
  /** 按 runId 或 taskId 查询单次运行记录；缺省返回最新一条。 */
  findRun: (query: { runId?: string; taskId?: string }) => AutomationRunRecord | undefined;
  /** 可选读取后台任务会话的完整最终回复（有界截断，避免塞爆总控上下文）。 */
  readRunFullReport?: (run: AutomationRunRecord) => string | undefined;
  /** 向运行中/排队中后台任务追加消息（followUp/steer），或对已完成运行在原会话续跑。 */
  followupTask: (input: PersonalFollowupInput) => Promise<PersonalFollowupResult> | PersonalFollowupResult;
  /** 停止正在运行或排队中的后台任务。 */
  cancelTask: (taskId: string) => { stopped: boolean; message: string };
}

const MAX_FULL_REPORT_CHARS = 6_000;

function clipReport(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_FULL_REPORT_CHARS
    ? `${trimmed.slice(0, MAX_FULL_REPORT_CHARS)}\n…（已截断，完整记录可在工作台打开对应会话查看）`
    : trimmed;
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 构建 Personal Agent 专属轻路由工具（配合既有 task_dispatch / task_status / memory_*）。 */
export function buildPersonalTools(ctx: PersonalToolContext): ToolDefinition[] {
  return [
    defineTool({
      name: "roster_list",
      label: "查看助手与工作区名录",
      description: "查看置顶项目路由表、可调度专业助手（能力/技能/常用工作区/近期任务）与已知工作区简介，用于为 task_dispatch 匹配准确目标。",
      promptSnippet: "roster_list: 查询项目路由表、可调度助手能力与工作区简介名录",
      parameters: Type.Object({
        filter: Type.Optional(Type.String({ description: "可选关键字，按别名/名称/能力/路径过滤" }))
      }),
      execute: async (_id, params) => {
        const keyword = trimmedString((params as { filter?: unknown }).filter).toLowerCase();
        const allRoutes = ctx.listRoutes?.() ?? [];
        const allAgents = ctx.listAgents();
        const allWorkspaces = ctx.listWorkspaces();
        const agentNameById = new Map(allAgents.map((agent) => [agent.id, agent.name]));
        const allowList = ctx.allowedAgentIds?.();
        const routes = keyword
          ? allRoutes.filter((r) => `${r.name} ${r.aliases.join(" ")} ${r.workspace} ${r.agentId ?? ""} ${r.note ?? ""}`.toLowerCase().includes(keyword))
          : allRoutes;
        const agents = keyword
          ? allAgents.filter((a) => `${a.id} ${a.name} ${a.description} ${a.boundWorkspace ?? ""} ${(a.capabilities ?? []).join(" ")} ${(a.skills ?? []).join(" ")} ${(a.recentTasks ?? []).join(" ")}`.toLowerCase().includes(keyword))
          : allAgents;
        const workspaces = keyword
          ? allWorkspaces.filter((w) => `${w.name} ${w.path} ${w.summary ?? ""} ${w.recentAgentName ?? ""} ${w.recentAgentId ?? ""}`.toLowerCase().includes(keyword))
          : allWorkspaces;
        const lines: string[] = [];
        if (routes.length > 0) {
          lines.push(`项目路由表（最高优先级，命中别名/关键词直接按此派单，共 ${routes.length} 条）：`);
          for (const route of routes) {
            const aliasText = route.aliases.length > 0 ? ` [别名:${route.aliases.join("/")}]` : "";
            const targetAgent = route.agentId
              ? `${agentNameById.get(route.agentId) ?? route.agentId} (${route.agentId})`
              : "自动匹配";
            const extras = [
              `默认助手:${targetAgent}`,
              route.accessMode ? `专属权限:${route.accessMode}` : "",
              route.note ? `备注:${route.note}` : ""
            ].filter(Boolean);
            lines.push(`- ${route.name}${aliasText} → ${route.workspace} | ${extras.join(" · ")}`);
          }
          lines.push("");
        }
        const whitelistNote = allowList && allowList.length > 0 ? "（已启用可调度白名单）" : "";
        lines.push(`可用专业助手（${agents.length}）${whitelistNote}：`);
        if (agents.length === 0) {
          lines.push("- 无匹配助手");
        } else {
          for (const agent of agents) {
            const skillSummary = agent.skills && agent.skills.length > 0
              ? `技能:${agent.skills.slice(0, 6).join("/")}${agent.skills.length > 6 ? ` 等${agent.skills.length}项` : ""}`
              : "";
            const extras = [
              agent.capabilities && agent.capabilities.length > 0 ? `能力:${agent.capabilities.join("/")}` : "",
              skillSummary,
              agent.defaultModel ? `模型:${agent.defaultModel}` : "",
              agent.boundWorkspace ? `常用工作区:${agent.boundWorkspace}` : "",
              agent.recentTasks && agent.recentTasks.length > 0 ? `近期任务:${agent.recentTasks.slice(0, 3).join(" / ")}` : ""
            ].filter(Boolean);
            lines.push(`- ${agent.id}（${agent.name}）：${agent.description || "无简介"}${extras.length ? ` [${extras.join(" · ")}]` : ""}`);
          }
        }
        lines.push("");
        lines.push(`已知工作区（${workspaces.length}）：`);
        if (workspaces.length === 0) {
          lines.push("- 无匹配工作区");
        } else {
          for (const ws of workspaces) {
            const extras = [
              ws.summary ? `简介:${ws.summary}` : "",
              ws.recentAgentName ? `最近负责:${ws.recentAgentName}${ws.recentAgentId ? ` (${ws.recentAgentId})` : ""}` : ""
            ].filter(Boolean);
            lines.push(`- ${ws.name}：${ws.path}${ws.exists ? "" : "（目录不存在）"}${extras.length ? ` [${extras.join(" · ")}]` : ""}`);
          }
        }
        lines.push("");
        lines.push(`后台派发默认权限：${ctx.workerAccessMode()}（写工作区放行，高风险命令走审批回传）。`);
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { routeCount: routes.length, agentCount: agents.length, workspaceCount: workspaces.length }
        };
      }
    }),
    defineTool({
      name: "task_result",
      label: "读取后台任务交付详情",
      description: "按 runId 或 taskId 读取后台任务的完整结论、耗时、改动文件列表与报错详情（不传参数则返回最近一条运行）。",
      promptSnippet: "task_result: 读取后台任务的完整输出与改动文件清单",
      parameters: Type.Object({
        runId: Type.Optional(Type.String({ description: "运行记录 id（精确查询）" })),
        taskId: Type.Optional(Type.String({ description: "任务 id（取该任务最近一次运行）" }))
      }),
      execute: async (_id, params) => {
        const input = params as { runId?: unknown; taskId?: unknown };
        const runId = trimmedString(input.runId) || undefined;
        const taskId = trimmedString(input.taskId) || undefined;
        const run = ctx.findRun({ ...(runId ? { runId } : {}), ...(taskId ? { taskId } : {}) });
        if (!run) {
          return {
            content: [{ type: "text", text: "未找到匹配的后台运行记录。" }],
            details: {
              found: false,
              runId: undefined as string | undefined,
              taskId: undefined as string | undefined,
              status: undefined as string | undefined,
              changedFiles: 0
            }
          };
        }
        const full = clipReport(ctx.readRunFullReport?.(run) ?? run.preview);
        const lines: string[] = [
          `任务：${run.taskName}（taskId=${run.taskId} · runId=${run.id}）`,
          `执行助手：${run.agentName}（${run.agentId}）`,
          `工作区：${run.workspace ?? "未知"}`,
          `状态：${run.status} · 耗时 ${Math.max(0, Math.round(run.durationMs / 1000))}s${run.round && run.round > 1 ? ` · 第 ${run.round} 轮` : ""}`
        ];
        if (run.changedFiles && run.changedFiles.length > 0) {
          const paths = run.changedFiles.map((file) => file.path);
          lines.push(`改动文件（${paths.length}）：${paths.slice(0, 20).join(", ")}${paths.length > 20 ? " …" : ""}`);
        }
        if (run.error) lines.push(`错误：${run.error}`);
        if (full) {
          lines.push("");
          lines.push("交付内容：");
          lines.push(full);
        }
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: {
            found: true,
            runId: run.id as string | undefined,
            taskId: run.taskId as string | undefined,
            status: run.status as string | undefined,
            changedFiles: run.changedFiles?.length ?? 0
          }
        };
      }
    }),
    defineTool({
      name: "task_followup",
      label: "追加指令或原会话续跑",
      description: "向正在运行或排队中的后台任务追加消息/纠偏，或对已结束任务在原工作区会话增量续跑。传 taskId（运行中/排队中优先）或 runId（精确历史运行）。",
      promptSnippet: "task_followup: 向运行中/排队中后台会话追加消息（followUp/steer），或对已结束任务原会话续跑",
      parameters: Type.Object({
        taskId: Type.Optional(Type.String({ description: "任务 id（运行中/排队中直接注入或并入提示词，刚结束自动转原会话续跑）" })),
        runId: Type.Optional(Type.String({ description: "历史运行记录 id（来自回报或 task_result）" })),
        feedback: Type.String({ description: "要追加的新要求、纠偏指令或补充修改意见" }),
        mode: Type.Optional(Type.String({ description: "仅运行中生效：followUp（默认，本轮收尾后同会话续做）| steer（下一次模型调用前立即纠偏）" }))
      }),
      execute: async (_id, params) => {
        const input = params as { taskId?: unknown; runId?: unknown; feedback?: unknown; mode?: unknown };
        const taskId = trimmedString(input.taskId) || undefined;
        const runId = trimmedString(input.runId) || undefined;
        const feedback = trimmedString(input.feedback);
        if (!taskId && !runId) throw new Error("请提供 taskId 或 runId");
        if (!feedback) throw new Error("feedback 不能为空");
        const mode: PersonalFollowupMode = input.mode === "steer" ? "steer" : "followUp";
        const result = await ctx.followupTask({
          ...(taskId ? { taskId } : {}),
          ...(runId ? { runId } : {}),
          feedback,
          mode
        });
        let text: string;
        if (result.delivery === "steer") {
          text = `已向运行中的后台任务 #${result.taskId}「${result.taskName}」立即插话纠偏（将在下一次模型调用前生效）。`;
        } else if (result.delivery === "followUp") {
          text = `已向运行中的后台任务 #${result.taskId}「${result.taskName}」追加消息（本轮结束后将在同一会话继续执行，完成后统一回报）。`;
        } else if (result.delivery === "queued") {
          text = `任务 #${result.taskId}「${result.taskName}」仍在排队等待启动，已将补充要求并入其执行指令，启动后一并落实。`;
        } else {
          text = `已将修改意见派回原会话续跑：「${result.taskName}」（第 ${result.round} 轮，taskId=${result.taskId}）。完成后会自动回报。`;
        }
        return {
          content: [{ type: "text", text }],
          details: result
        };
      }
    }),
    defineTool({
      name: "task_cancel",
      label: "中止后台任务",
      description: "停止一个正在执行或仍在排队的后台派发任务。",
      promptSnippet: "task_cancel: 停止运行中或排队中的后台任务",
      parameters: Type.Object({
        taskId: Type.String({ description: "要中止的任务 id" })
      }),
      execute: async (_id, params) => {
        const taskId = trimmedString((params as { taskId?: unknown }).taskId);
        if (!taskId) throw new Error("taskId 不能为空");
        const result = ctx.cancelTask(taskId);
        return {
          content: [{ type: "text", text: result.message }],
          details: result
        };
      }
    })
  ];
}

/**
 * Personal 模式主线会话的活动工具集：严格只保留轻量编排、派发、定时、记忆与按需视觉工具，
 * 屏蔽代码/Shell/浏览器/SSH/电脑控制/设计/MCP/团队/提问，确保前缀轻且总控不亲自卡死在重任务里。
 */
export function personalSessionToolNames(input: {
  personalTools: readonly ToolDefinition[];
  automationTools: readonly ToolDefinition[];
  memoryTools: readonly ToolDefinition[];
  visionTools: readonly ToolDefinition[];
  includeVision: boolean;
}): string[] {
  return [
    ...input.personalTools.map((tool) => tool.name),
    ...input.automationTools.map((tool) => tool.name),
    ...input.memoryTools.map((tool) => tool.name),
    ...(input.includeVision ? input.visionTools.map((tool) => tool.name) : [])
  ];
}

export interface PersonalTaskCallbackInput {
  runId: string;
  taskId: string;
  taskName: string;
  agentName: string;
  workspace: string;
  status: "ok" | "error" | "aborted";
  durationMs: number;
  round?: number;
  changedFiles?: readonly string[];
  preview?: string;
  error?: string;
}

function statusLabel(status: "ok" | "error" | "aborted"): string {
  if (status === "ok") return "已完成";
  if (status === "aborted") return "已中止";
  return "执行失败";
}

/** 构造注入 Personal 主线会话的后台任务回执文本（供总控总结并汇报给用户）。 */
export function formatPersonalTaskCallbackPrompt(input: PersonalTaskCallbackInput): string {
  const wsName = basename(input.workspace) || input.workspace;
  const seconds = Math.max(0, Math.round(input.durationMs / 1000));
  const roundPart = input.round && input.round > 1 ? ` · 第 ${input.round} 轮` : "";
  const lines = [
    `[后台任务回报] ${input.taskName}（${statusLabel(input.status)}${roundPart}）`,
    `runId: ${input.runId} | taskId: ${input.taskId} | 助手: ${input.agentName} | 工作区: ${wsName} (${input.workspace}) | 耗时: ${seconds}s`
  ];
  if (input.changedFiles && input.changedFiles.length > 0) {
    const shown = input.changedFiles.slice(0, 12).join(", ");
    lines.push(`改动文件（${input.changedFiles.length}）：${shown}${input.changedFiles.length > 12 ? " …" : ""}`);
  }
  if (input.error) lines.push(`失败原因：${input.error}`);
  if (input.preview) lines.push(`输出摘要：${input.preview}`);
  lines.push("");
  lines.push("请向用户简洁汇报这次后台任务的结论与关键产物（如需更多细节可调用 task_result；若用户后续要求补充可直接用 task_followup）。");
  return lines.join("\n");
}

/** 构造外部 IM 兜底主动通知正文（当总控主线无法起回合或未绑定 IM 时直接推送给唯一 Bot）。 */
export function formatPersonalProactiveNotice(input: PersonalTaskCallbackInput): { title: string; text: string; tone: "answer" | "error" | "neutral" } {
  const wsName = basename(input.workspace) || input.workspace;
  const seconds = Math.max(0, Math.round(input.durationMs / 1000));
  const icon = input.status === "ok" ? "✅" : input.status === "aborted" ? "⏹" : "❌";
  const lines = [
    `${icon} **${input.taskName}**（${statusLabel(input.status)}）`,
    `助手：${input.agentName} · 工作区：\`${wsName}\` · 耗时 ${seconds}s`
  ];
  if (input.changedFiles && input.changedFiles.length > 0) {
    const shown = input.changedFiles.slice(0, 8).map((file) => `\`${file}\``).join("、");
    lines.push(`改动文件（${input.changedFiles.length}）：${shown}${input.changedFiles.length > 8 ? " 等" : ""}`);
  }
  if (input.error) lines.push(`\n错误：${input.error}`);
  else if (input.preview) lines.push(`\n${input.preview}`);
  return {
    title: `Personal Agent · ${input.taskName}`,
    text: lines.join("\n"),
    tone: input.status === "ok" ? "answer" : input.status === "aborted" ? "neutral" : "error"
  };
}
