import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  probeWorkspaceProfile,
  renderCompactWorkspaceProfile,
  renderWorkspaceProfile
} from "./personal-workspace-profile.js";
import type {
  AccessMode,
  AgentProfile,
  AutomationRunRecord,
  PersonalDispatchIntelAgent,
  PersonalDispatchRoute,
  PersonalModeSettings,
  PersonalWorkerOutcome
} from "../shared/protocol.js";
import {
  normalizePersonalWorkspaceKey,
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
  "纯路由纪律：派单时原样保留用户原始诉求与显式约束，routing_note 只写极简背景或约束（≤160字）；严禁在没看过代码的情况下替专业助手编写实现方案、技术选型或验收清单。收到后台助手的待拍板问题（human_question）时，原样向用户转述，绝不擅自替用户拍板。",
  "三档置信度派单协议（不确定目标时先调 `roster_list` 查看工作区分组、置顶项目路由表、助手能力与工作区简介）：",
  "- 高置信度：命中项目路由表或工作区分组，或用户已明确项目/工作区路径与合适助手 → 立即调 `task_dispatch` 显式传 `agentId` 与目标 `workspace` 绝对路径（缺省直接沿用路由/分组/全局上限，勿随意降权；涉及 SSH/终端/浏览器查询或操作时严禁降权到 `read-only`，否则系统会直接拦截），并用一句话具体说明「派给谁、在哪个项目、做什么」。多个不冲突工作区可并行派发。",
  "- 工作区分组派单协同：当用户提到一个系统/分组（如「A 系统」）时，先用 `roster_list(filter=分组名)` 查清组内成员服务与画像——(1) 定向排查/修改：优先挑选最相关的 1–3 个具体成员工作区派单（保留各仓独立并发锁与 Worktree 隔离，且组内兄弟仓已互通）；(2) 上下游跨服务契约改造：先派上游产出契约结论，回传后再带着契约并发派下游；(3) 全组只读巡检/盘点：可并发扇出到各成员工作区（由批次汇聚汇总），或派到分组级会话目录联合只读排查；涉及 3 个及以上成员仓库的批量改写前，如用户未明确授权全组修改，先列出受影响服务清单请用户确认。",
  "- 中置信度（只读先探，改写先确认）：目标在 2–3 个候选项目间略有歧义时，若只是本地文件只读检索（不含 SSH/终端/浏览器操作），可先以 `accessMode=\"read-only\"` 派最可能助手快速探明再汇报；若涉及改代码、写文件、SSH 或执行副作用命令，绝不盲猜乱改，先给出简洁候选项（项目 + 助手）请用户一句话拍板。",
  "- 低置信度：无法识别项目或未找到对应工作区时，先列出 `roster_list` 里的候选项目与可用助手请用户指定，严禁留空工作区、派到 `personal-home` 或派给总控自己。",
  "追踪与追加：查看完整交付用 `task_result`；向运行中/排队中/已完成或失败/超时任务追加纠偏、重试或续跑，优先用 `task_followup` 复用原会话（支持 `mode=\"followUp\"` 或 `\"steer\"`），避免重复 `task_dispatch`；中止用 `task_cancel`。",
  "自主定时与延时盯梢：遇到用户预约提醒、长周期事项需稍后复核、或后台助手以 `partial` 回报「已启动长耗时任务、建议 N 分钟后复查」时，可主动调 `automation_create(after_seconds=..., target=\"session\")` 给总控主线定闹钟；到点唤醒后再查 `task_status` 或用 `task_followup` 让原助手复核，直至闭环。",
  "回执与退单：收到 `[后台任务回报]` / `[后台任务批量回报]` 时用自然第一人称“我”直接汇报核心结论、客观验证证据（改动文件数/测试结果/产物）与待处理项，正文绝不裸露 `runId`/`taskId` 或长路径清单（外部 IM 保持极简）；收到 `[后台任务进度汇总]` 时只用 2–4 句简报阶段进展；收到退单重路由回报时，按退单原因重新核对 `roster_list` 并改派或向用户确认。",
  "路由与记忆：用户明确告知新项目简称、路径与默认助手时，用 `personal_route_upsert` 沉淀进正式项目路由表（不放宽权限）；用户的长期称呼、沟通风格与跨项目通用偏好用 `memory_save(pinned=true)` 写入个人库，后续所有后台助手都会自动继承。"
].join("\n");

/** 注入由 Personal 总控派发的后台工作区提示词尾部（仅 2 行，非派单会话零成本）。 */
export const PERSONAL_DISPATCH_WORKER_HINT = [
  "[后台派单回报规范] 若遇方向歧义需用户拍板、仅完成半成品、需等待数分钟以上的后台长任务稍后复查、核对后无需改动或发现派错项目/助手，请调用 `worker_report(state, summary, human_question?, handback_reason?)` 如实声明（等待长任务请报 `partial` 并写明当前进度/PID 与建议复查时间，交由总控定时调度，勿在工单会话内自建 `target=\"session\"` 定时）；切勿把未决问题埋在普通正文里假装已完成。",
  "正常顺利完成全部要求并验证通过时，可直接收尾或调 `worker_report(state=\"ready\", summary)`。"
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
    ...(personal?.avatar ? { avatar: personal.avatar } : {}),
    systemPrompt: mergePersonalSystemPrompt(PERSONAL_CONCIERGE_SYSTEM_PROMPT, personal?.systemPrompt, name),
    divMode: personal?.divMode ?? "off",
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
      const customAvatar = personal?.avatar;
      const customTagline = personal?.tagline?.trim();
      const customPrompt = personal?.systemPrompt?.trim();
      if (!customName && !customAvatar && !customTagline && !customPrompt && !personal?.defaultModel && !personal?.defaultThinkingLevel && !personal?.divMode) {
        return matched;
      }
      return {
        ...matched,
        ...(customName ? { name: customName } : {}),
        ...(customAvatar ? { avatar: customAvatar } : {}),
        ...(customTagline ? { description: customTagline } : {}),
        ...(customPrompt || customName
          ? { systemPrompt: mergePersonalSystemPrompt(matched.systemPrompt, customPrompt, customName) }
          : {}),
        ...(personal?.defaultModel ? { defaultModel: personal.defaultModel } : {}),
        ...(personal?.defaultThinkingLevel ? { defaultThinkingLevel: personal.defaultThinkingLevel } : {}),
        ...(personal?.divMode ? { divMode: personal.divMode } : {})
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
  /** 轻量项目画像完整文本（技术栈 + 一句话 + 约束 + 项目记忆，≤ 200 字）。 */
  summary?: string;
  /** 精简项目画像文本（仅技术栈 + 一句话，供精简视图单行使用）。 */
  compactSummary?: string;
  /** 该工作区常用助手 Top 3（带时间衰减使用次数、成功率与退单熔断标记）。 */
  topAgents?: PersonalDispatchIntelAgent[];
  /** 近 14 天高频改动目录 Top 3。 */
  hotDirs?: string[];
  /** 近期成功完成任务名（最多 3 条）。 */
  recentTasks?: string[];
  /** 近 30 天退单/权限拦截避坑提示（最多 2 条）。 */
  notes?: string[];
  /** 衰减后总活跃度（uses 之和），用于工作区排序。 */
  activity?: number;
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

function clipText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

/**
 * 轻量提取工作区项目画像（L1 多语言清单 + AGENTS.md/README 一句话与硬约束 + .pidesktop/memory），
 * 带指纹 + TTL 内存缓存，避免高频 `roster_list` 重复扫盘。
 */
export function inspectWorkspaceSummary(
  workspacePath: string,
  options: { now?: number; ttlMs?: number; bypassCache?: boolean } = {}
): string | undefined {
  return renderWorkspaceProfile(probeWorkspaceProfile(workspacePath, options));
}

/** 提取精简工作区画像（技术栈 + 一句话），复用同一份 L1 指纹缓存。 */
export function inspectWorkspaceCompactSummary(
  workspacePath: string,
  options: { now?: number; ttlMs?: number; bypassCache?: boolean } = {}
): string | undefined {
  return renderCompactWorkspaceProfile(probeWorkspaceProfile(workspacePath, options));
}

function formatCompactTopAgents(agents?: readonly PersonalDispatchIntelAgent[]): string {
  if (!agents || agents.length === 0) return "";
  const items = agents.slice(0, 2).map((agent) => {
    const bits = [`${Math.max(1, Math.round(agent.uses))}次`];
    if (agent.rate !== undefined) bits.push(`${Math.round(agent.rate * 100)}%`);
    if (agent.warn === "handback") bits.push("⚠");
    return `${agent.id}(${bits.join("·")})`;
  });
  return `常用:${items.join("/")}`;
}

function formatCompactWorkspaceLine(ws: PersonalRosterWorkspace): string {
  const prefix = `- ${ws.name}：${ws.path}${ws.exists ? "" : "（目录不存在）"}`;
  const agentsPart = formatCompactTopAgents(ws.topAgents);
  const rawProfile = ws.compactSummary ?? ws.summary ?? "";
  const maxBracketChars = Math.max(28, 90 - prefix.length - 3);
  const parts: string[] = [];
  if (rawProfile) {
    const profileBudget = agentsPart
      ? Math.max(12, maxBracketChars - agentsPart.length - 3)
      : maxBracketChars;
    const clippedProfile = clipText(rawProfile, profileBudget);
    if (clippedProfile) parts.push(clippedProfile);
  }
  if (agentsPart) parts.push(agentsPart);
  if (parts.length === 0) return prefix;
  const bracket = clipText(parts.join(" · "), Math.max(maxBracketChars, agentsPart.length + 15));
  return `${prefix} [${bracket}]`;
}

function formatExpandedWorkspaceBlock(ws: PersonalRosterWorkspace): string[] {
  const block: string[] = [];
  block.push(`[${ws.name}] ${ws.path}${ws.exists ? "" : "（目录不存在）"}`);
  if (ws.summary) block.push(`画像：${clipText(ws.summary, 140)}`);
  if (ws.hotDirs && ws.hotDirs.length > 0) block.push(`近期热区：${ws.hotDirs.slice(0, 3).join(" · ")}`);
  if (ws.recentTasks && ws.recentTasks.length > 0) block.push(`近期任务：${ws.recentTasks.slice(0, 3).join(" / ")}`);
  if (ws.topAgents && ws.topAgents.length > 0) {
    block.push("常用助手：");
    ws.topAgents.slice(0, 3).forEach((agent, index) => {
      const stats: string[] = [`${Math.max(1, Math.round(agent.uses))}次`];
      if (agent.warn === "handback") {
        stats.push("⚠近期退单");
      } else if (agent.rate !== undefined) {
        stats.push(`成功${Math.round(agent.rate * 100)}%`);
      } else {
        stats.push(agent.hint === "workbench" ? "工作台常用" : "样本少");
      }
      block.push(`  ${index + 1}. ${agent.id}（${agent.name}）${stats.join(" · ")}`);
    });
  }
  if (ws.notes && ws.notes.length > 0) {
    block.push(`避坑：${clipText(ws.notes.slice(0, 2).join("；"), 105)}`);
  }
  const joined = block.join("\n");
  if (joined.length <= 350) return block;
  return [`${joined.slice(0, 349)}…`];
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

export interface PersonalRouteUpsertInput {
  name: string;
  workspace: string;
  aliases?: string[];
  agentId?: string;
  note?: string;
}

export interface PersonalRosterGroup {
  id: string;
  name: string;
  aliases: string[];
  note?: string;
  homeWorkspace?: string;
  defaultAgentId?: string;
  accessMode?: AccessMode;
  worktreeIsolation?: boolean;
  /** 分组记忆库摘要标题（最多 3 条，供总控快速了解该系统公共约定）。 */
  memoryTitles?: string[];
  members: PersonalRosterWorkspace[];
}

export interface PersonalRosterSshHost {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  groupName?: string;
  connected?: boolean;
}

export interface PersonalToolContext {
  /** 个人日常主目录（Home，可选）：未指定业务项目时的日常默认落点。 */
  homeWorkspace?: () => string | undefined;
  /** 读取已配置的工作区分组（含组内成员画像与分组记忆标题）。 */
  listGroups?: () => PersonalRosterGroup[];
  /** 读取显式项目路由表（置顶返回，最高优先级）。 */
  listRoutes?: () => PersonalDispatchRoute[];
  /** 当前是否配置了可调度助手白名单（仅用于输出提示）。 */
  allowedAgentIds?: () => string[] | undefined;
  /** 读取可用专业助手名录（实时读取，避免长闭包持旧快照）。 */
  listAgents: () => PersonalRosterAgent[];
  /** 读取已知工作区列表（路由工作区 + 最近工作区 + 默认工作区）。 */
  listWorkspaces: () => PersonalRosterWorkspace[];
  /** 可选读取已配置的 SSH 主机清单（P3.3：仅在 SSH 总闸开启且存在主机时追加展示，零工具描述开销）。 */
  listSshHosts?: () => Promise<PersonalRosterSshHost[]> | PersonalRosterSshHost[];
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
  /** 受控新增或更新项目路由表条目（只改名称/别名/目录/默认助手/备注，绝不放宽权限上限）。 */
  upsertRoute?: (input: PersonalRouteUpsertInput) => { action: "created" | "updated"; route: PersonalDispatchRoute };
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

/** 构建 Personal Agent 专属轻路由工具（配合既有 task_dispatch / task_status / memory_*；严控前缀 token 预算）。 */
export function buildPersonalTools(ctx: PersonalToolContext): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    defineTool({
      name: "roster_list",
      label: "查看助手与工作区名录",
      description: "查看置顶项目路由表、可调度助手与已知工作区简介，用于匹配派单目标。",
      promptSnippet: "roster_list: 查询项目路由表、可调度助手能力与工作区简介",
      parameters: Type.Object({
        filter: Type.Optional(Type.String({ description: "可选过滤关键字" }))
      }),
      execute: async (_id, params) => {
        const keyword = trimmedString((params as { filter?: unknown }).filter).toLowerCase();
        const allGroups = ctx.listGroups?.() ?? [];
        const allRoutes = ctx.listRoutes?.() ?? [];
        const allAgents = ctx.listAgents();
        const allWorkspaces = ctx.listWorkspaces();
        let allSshHosts: PersonalRosterSshHost[] = [];
        if (ctx.listSshHosts) {
          try {
            allSshHosts = (await ctx.listSshHosts()) ?? [];
          } catch {
            allSshHosts = [];
          }
        }
        const sshHosts = keyword
          ? allSshHosts.filter((host) => `${host.name} ${host.host} ${host.username} ${host.groupName ?? ""}`.toLowerCase().includes(keyword))
          : allSshHosts;
        const agentNameById = new Map(allAgents.map((agent) => [agent.id, agent.name]));
        const allowList = ctx.allowedAgentIds?.();
        const groups = keyword
          ? allGroups.filter((group) => {
              const groupSelfMatch = `${group.name} ${group.aliases.join(" ")} ${group.note ?? ""} ${(group.memoryTitles ?? []).join(" ")}`.toLowerCase().includes(keyword);
              if (groupSelfMatch) return true;
              return group.members.some((w) => [
                w.name,
                w.path,
                w.summary ?? "",
                w.compactSummary ?? "",
                ...(w.topAgents ?? []).map((a) => `${a.id} ${a.name}`),
                ...(w.hotDirs ?? []),
                ...(w.recentTasks ?? []),
                ...(w.notes ?? [])
              ].join(" ").toLowerCase().includes(keyword));
            })
          : allGroups;
        const groupedMemberKeys = new Set<string>();
        for (const group of allGroups) {
          for (const member of group.members) groupedMemberKeys.add(normalizePersonalWorkspaceKey(member.path));
          if (group.homeWorkspace) groupedMemberKeys.add(normalizePersonalWorkspaceKey(group.homeWorkspace));
        }
        const routes = keyword
          ? allRoutes.filter((r) => `${r.name} ${r.aliases.join(" ")} ${r.workspace} ${r.agentId ?? ""} ${r.note ?? ""}`.toLowerCase().includes(keyword))
          : allRoutes;
        const agents = keyword
          ? allAgents.filter((a) => `${a.id} ${a.name} ${a.description} ${a.boundWorkspace ?? ""} ${(a.capabilities ?? []).join(" ")} ${(a.skills ?? []).join(" ")} ${(a.recentTasks ?? []).join(" ")}`.toLowerCase().includes(keyword))
          : allAgents;
        const ungroupedWorkspaces = allWorkspaces.filter((w) => !groupedMemberKeys.has(normalizePersonalWorkspaceKey(w.path)));
        const workspacesMatched = keyword
          ? ungroupedWorkspaces.filter((w) => [
              w.name,
              w.path,
              w.summary ?? "",
              w.compactSummary ?? "",
              ...(w.topAgents ?? []).map((a) => `${a.id} ${a.name}`),
              ...(w.hotDirs ?? []),
              ...(w.recentTasks ?? []),
              ...(w.notes ?? [])
            ].join(" ").toLowerCase().includes(keyword))
          : ungroupedWorkspaces;
        const routeOrder = new Map<string, number>();
        allRoutes.forEach((route, idx) => {
          const k = normalizePersonalWorkspaceKey(route.workspace);
          if (!routeOrder.has(k)) routeOrder.set(k, idx);
        });
        const workspaces = workspacesMatched.slice().sort((a, b) => {
          const aRoute = routeOrder.get(normalizePersonalWorkspaceKey(a.path));
          const bRoute = routeOrder.get(normalizePersonalWorkspaceKey(b.path));
          if (aRoute !== undefined && bRoute !== undefined) return aRoute - bRoute;
          if (aRoute !== undefined) return -1;
          if (bRoute !== undefined) return 1;
          return (b.activity ?? 0) - (a.activity ?? 0);
        });
        const expandedWorkspaceView = Boolean(keyword) && workspaces.length > 0 && workspaces.length <= 3;
        const lines: string[] = [];
        const homeWs = ctx.homeWorkspace?.()?.trim();
        if (homeWs) {
          lines.push(`个人日常主目录（Home）：${homeWs}`);
          lines.push("（日常问答、写文档/日报、整理飞书附件或未指定业务项目时优先派往此目录；涉及特定业务仓库时按下方挂载项目派单）");
          lines.push("");
        }
        if (groups.length > 0) {
          lines.push(`工作区分组（同组共享分组记忆/资源与读写边界，共 ${groups.length} 组）：`);
          for (const group of groups) {
            const aliasText = group.aliases.length > 0 ? ` [别名:${group.aliases.join("/")}]` : "";
            const targetAgent = group.defaultAgentId
              ? `${agentNameById.get(group.defaultAgentId) ?? group.defaultAgentId} (${group.defaultAgentId})`
              : "自动匹配";
            const extras = [
              `成员:${group.members.length}个`,
              `默认助手:${targetAgent}`,
              group.accessMode ? `权限上限:${group.accessMode}` : "",
              group.worktreeIsolation ? "Worktree隔离" : "",
              group.note ? `说明:${clipText(group.note, 80)}` : ""
            ].filter(Boolean);
            lines.push(`- 【${group.name}】${aliasText} | ${extras.join(" · ")}`);
            if (group.homeWorkspace) {
              lines.push(`  分组级工作区：${group.homeWorkspace}`);
            }
            if (group.memoryTitles && group.memoryTitles.length > 0) {
              lines.push(`  分组记忆：${clipText(group.memoryTitles.slice(0, 3).join(" / "), 120)}`);
            }
            const showExpandedMembers = Boolean(keyword) && groups.length === 1 && group.members.length <= 4;
            for (const member of group.members) {
              if (showExpandedMembers) {
                lines.push(...formatExpandedWorkspaceBlock(member).map((l) => `  ${l}`));
              } else {
                lines.push(`  ${formatCompactWorkspaceLine(member)}`);
              }
            }
          }
          lines.push("");
        }
        if (routes.length > 0) {
          lines.push(`项目路由表（最高优先级，命中别名/关键词直接按此派单，共 ${routes.length} 条）：`);
          for (const route of routes) {
            const aliasText = route.aliases.length > 0 ? ` [别名:${route.aliases.join("/")}]` : "";
            const targetAgent = route.agentId
              ? `${agentNameById.get(route.agentId) ?? route.agentId} (${route.agentId})`
              : "自动匹配";
            const extras = [
              `默认助手:${targetAgent}`,
              route.accessMode ? `权限上限:${route.accessMode}` : "",
              route.worktreeIsolation ? "Worktree隔离" : "",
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
        lines.push(`${allGroups.length > 0 ? "未分组工作区" : "已知工作区"}（${workspaces.length}）：`);
        if (workspaces.length === 0) {
          lines.push("- 无匹配工作区");
        } else if (expandedWorkspaceView) {
          workspaces.forEach((ws, idx) => {
            if (idx > 0) lines.push("");
            lines.push(...formatExpandedWorkspaceBlock(ws));
          });
        } else {
          for (const ws of workspaces) {
            lines.push(formatCompactWorkspaceLine(ws));
          }
        }
        if (sshHosts.length > 0) {
          lines.push("");
          lines.push(`可用 SSH 主机（共 ${sshHosts.length} 台，派单至开启 ssh 工具的助手即可远程巡检/排障）：`);
          for (const host of sshHosts.slice(0, 12)) {
            const groupTag = host.groupName ? `[${host.groupName}] ` : "";
            const connTag = host.connected ? " [已连接]" : "";
            lines.push(`- ${groupTag}${host.name}（${host.username}@${host.host}:${host.port}）${connTag}`);
          }
          if (sshHosts.length > 12) {
            lines.push(`- …其余 ${sshHosts.length - 12} 台，可传 filter 关键词缩小范围`);
          }
        }
        lines.push("");
        lines.push(`后台派发默认权限上限：${ctx.workerAccessMode()}（只可降权不可提权；高风险命令走审批回传）。`);
        lines.push("常用=派单+工作台使用按时间衰减；成功率=验收通过/(通过+打回+退单)。");
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { groupCount: groups.length, routeCount: routes.length, agentCount: agents.length, workspaceCount: workspaces.length, sshHostCount: sshHosts.length }
        };
      }
    }),
    defineTool({
      name: "task_result",
      label: "读取后台任务交付详情",
      description: "按 runId 或 taskId 读取后台任务的完整结论、改动文件、待拍板问题与报错（缺省取最近一条）。",
      promptSnippet: "task_result: 读取后台任务完整输出与改动清单",
      parameters: Type.Object({
        runId: Type.Optional(Type.String({ description: "运行记录 id" })),
        taskId: Type.Optional(Type.String({ description: "任务 id" }))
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
          `工作区：${run.workspace ?? "未知"}${run.worktreeBranch ? `（Worktree 分支: ${run.worktreeBranch}）` : ""}`,
          `状态：${run.status}${run.workerOutcome ? ` (${run.workerOutcome})` : ""} · 耗时 ${Math.max(0, Math.round(run.durationMs / 1000))}s${run.round && run.round > 1 ? ` · 第 ${run.round} 轮` : ""}`
        ];
        if (run.humanQuestion) lines.push(`待拍板问题：${run.humanQuestion}`);
        if (run.handbackReason) lines.push(`退单原因：${run.handbackReason}`);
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
      description: "向运行中/排队中后台任务追加或纠偏，或对已完成任务原会话续跑。",
      promptSnippet: "task_followup: 向后台任务追加指令（followUp/steer）或续跑",
      parameters: Type.Object({
        taskId: Type.Optional(Type.String({ description: "任务 id" })),
        runId: Type.Optional(Type.String({ description: "运行记录 id" })),
        feedback: Type.String({ description: "追加要求、用户拍板答复或纠偏意见" }),
        mode: Type.Optional(Type.String({ description: "followUp（默认）| steer（立即纠偏）" }))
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
      description: "停止运行中或排队中的后台派发任务。",
      promptSnippet: "task_cancel: 停止运行中或排队中的后台任务",
      parameters: Type.Object({
        taskId: Type.String({ description: "任务 id" })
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
    }),
    defineTool({
      name: "personal_route_upsert",
      label: "维护项目路由表",
      description: "根据用户明确告知，新增或更新项目路由表（名称/别名/目录/默认助手/备注）；不可修改权限上限。",
      promptSnippet: "personal_route_upsert: 新增或更新正式项目路由表（仅限用户明确要求）",
      parameters: Type.Object({
        name: Type.String({ description: "项目名称" }),
        workspace: Type.String({ description: "已存在工作区绝对路径" }),
        aliases: Type.Optional(Type.Array(Type.String(), { description: "别名列表" })),
        agentId: Type.Optional(Type.String({ description: "默认助手 id" })),
        note: Type.Optional(Type.String({ description: "派单备注" }))
      }),
      execute: async (_id, params) => {
        if (!ctx.upsertRoute) throw new Error("当前会话不支持维护项目路由表");
        const input = params as { name?: unknown; workspace?: unknown; aliases?: unknown; agentId?: unknown; note?: unknown };
        const name = trimmedString(input.name);
        const workspace = trimmedString(input.workspace);
        if (!name) throw new Error("name 不能为空");
        if (!workspace) throw new Error("workspace 不能为空");
        const aliases = Array.isArray(input.aliases)
          ? input.aliases.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
          : undefined;
        const agentId = trimmedString(input.agentId) || undefined;
        const note = trimmedString(input.note) || undefined;
        const res = ctx.upsertRoute({
          name,
          workspace,
          ...(aliases ? { aliases } : {}),
          ...(agentId ? { agentId } : {}),
          ...(note ? { note } : {})
        });
        return {
          content: [{ type: "text", text: `已${res.action === "created" ? "新增" : "更新"}项目路由「${res.route.name}」→ ${res.route.workspace}（已同步至设置页）。` }],
          details: res
        };
      }
    })
  ];
  return tools;
}

export interface PersonalWorkerReportPayload {
  state: PersonalWorkerOutcome;
  summary: string;
  humanQuestion?: string;
  questionOptions?: string[];
  handbackReason?: string;
  /** 显式声明的核心交付物相对路径或预览链接（最多 8 项，UI 置顶高亮）。 */
  deliverables?: string[];
}

/**
 * 构建仅注入「Personal 派发的后台工作区会话」的轻量结构化回报工具（~170 tokens）：
 * 让无人值守的后台助手能够显式提出待用户拍板的问题、声明半成品/受阻、静默声明无需改动（dropped）
 * 或将派错工作区/超范围的需求退单给总控重路由（handback）。
 */
export function buildPersonalWorkerReportTool(
  onReport: (payload: PersonalWorkerReportPayload) => void | Promise<void>
): ToolDefinition {
  return defineTool({
    name: "worker_report",
    label: "向总控结构化回报状态",
    description: "向个人总控如实声明本任务结局、提出待用户拍板的单一具体问题，或退单重路由。",
    promptSnippet: "worker_report: 声明任务结局（ready/partial/blocked/dropped/handback）或提出待拍板问题",
    parameters: Type.Object({
      state: Type.Union([
        Type.Literal("ready"),
        Type.Literal("partial"),
        Type.Literal("blocked"),
        Type.Literal("dropped"),
        Type.Literal("handback")
      ], { description: "ready=完成可验收 | partial=半成品草稿 | blocked=受阻待人拍板 | dropped=无需改动静默收口 | handback=派错/超范围退回总控重路由" }),
      summary: Type.String({ description: "简明事实摘要（结论、已验证证据或剩余阻塞）" }),
      human_question: Type.Optional(Type.String({ description: "需用户拍板的单一具体问题（会直接推送到抽屉与 IM）" })),
      question_options: Type.Optional(Type.Array(Type.String(), { description: "可选 2–4 个快捷选项" })),
      handback_reason: Type.Optional(Type.String({ description: "state=handback 时必填：说明为何不属当前工作区/助手范围" })),
      deliverables: Type.Optional(Type.Array(Type.String(), { description: "可选核心交付物相对路径或预览链接（最多 8 项，总控界面置顶高亮）" }))
    }),
    execute: async (_id, params) => {
      const raw = params as {
        state?: unknown;
        summary?: unknown;
        human_question?: unknown;
        question_options?: unknown;
        handback_reason?: unknown;
        deliverables?: unknown;
      };
      const state = raw.state;
      if (state !== "ready" && state !== "partial" && state !== "blocked" && state !== "dropped" && state !== "handback") {
        throw new Error("state 必须是 ready / partial / blocked / dropped / handback 之一");
      }
      const summary = trimmedString(raw.summary);
      if (!summary) throw new Error("summary 不能为空");
      const humanQuestion = trimmedString(raw.human_question) || undefined;
      const questionOptions = Array.isArray(raw.question_options)
        ? raw.question_options
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item) => item.trim().slice(0, 80))
            .slice(0, 4)
        : undefined;
      const handbackReason = trimmedString(raw.handback_reason) || undefined;
      if (state === "handback" && !handbackReason) {
        throw new Error("state=handback 时必须提供 handback_reason");
      }
      const deliverables = Array.isArray(raw.deliverables)
        ? [...new Set(
            raw.deliverables
              .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
              .map((item) => item.trim().slice(0, 300))
          )].slice(0, 8)
        : undefined;
      const payload: PersonalWorkerReportPayload = {
        state,
        summary: summary.slice(0, 1200),
        ...(humanQuestion ? { humanQuestion: humanQuestion.slice(0, 500) } : {}),
        ...(questionOptions && questionOptions.length > 0 ? { questionOptions } : {}),
        ...(handbackReason ? { handbackReason: handbackReason.slice(0, 300) } : {}),
        ...(deliverables && deliverables.length > 0 ? { deliverables } : {})
      };
      await onReport(payload);
      const replyText = payload.humanQuestion
        ? `已将待拍板问题实时上报给个人总控与用户（state=${state}）。`
        : state === "handback"
          ? `已退单至个人总控重路由（原因：${payload.handbackReason}）。`
          : `已记录结构化回报（state=${state}）。`;
      return {
        content: [{ type: "text", text: replyText }],
        details: payload
      };
    }
  });
}

/**
 * P3.4 可选前台只读速览工具（默认 OFF，关闭时不进活动工具集 = 零前缀开销）：
 * 严格限定仅可只读查看用户「个人主目录（Home）」与「收件箱（inbox）」内的文本文件，
 * 拒绝任何路径穿越/符号链接越界、拒绝二进制大文件，最大返回 8KB 内容。
 */
const QUICK_READ_MAX_BYTES = 128 * 1024;
const QUICK_READ_MAX_CHARS = 8_000;

function isPathInsideRoot(candidateReal: string, rootReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
}

export function buildPersonalQuickReadTool(deps: { allowedRoots: () => string[] }): ToolDefinition {
  return defineTool({
    name: "personal_quick_read",
    label: "速览个人主目录/收件箱文件",
    description: "只读查看个人主目录（Home）或收件箱中的单个文本文件或目录列表（无需派单即可直接查看，绝不修改文件）。",
    promptSnippet: "personal_quick_read: 直接只读速览个人主目录（Home）或收件箱内的文件/目录，无需派单",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "目标文件或目录路径（留空或填 . 表示列出个人主目录，也可填相对路径或绝对路径）" }))
    }),
    execute: async (_id, params) => {
      const rawPath = trimmedString((params as { path?: unknown }).path) || ".";
      const rawRoots = deps.allowedRoots().map((r) => r.trim()).filter(Boolean);
      const validRoots: string[] = [];
      for (const root of rawRoots) {
        try {
          if (existsSync(root) && statSync(root).isDirectory()) {
            validRoots.push(realpathSync(root));
          }
        } catch {
          /* 跳过不可访问目录 */
        }
      }
      if (validRoots.length === 0) {
        throw new Error("尚未配置可用的个人主目录（Home）或收件箱目录，请先在个人总控设置中指定 Home 目录。");
      }
      const candidate = isAbsolute(rawPath) ? resolve(rawPath) : resolve(validRoots[0]!, rawPath);
      if (!existsSync(candidate)) {
        throw new Error(`找不到目标路径：${rawPath}`);
      }
      const candidateReal = realpathSync(candidate);
      if (!validRoots.some((root) => isPathInsideRoot(candidateReal, root))) {
        throw new Error("安全边界拦截：personal_quick_read 仅允许只读访问个人主目录（Home）与收件箱目录内文件；业务仓库请通过 task_dispatch 派发专职助手读取。");
      }
      const st = statSync(candidateReal);
      if (st.isDirectory()) {
        const entries = readdirSync(candidateReal, { withFileTypes: true })
          .slice(0, 60)
          .map((e) => `${e.isDirectory() ? "[DIR] " : ""}${e.name}`);
        return {
          content: [{ type: "text" as const, text: `目录 ${candidateReal}（共 ${entries.length} 项）：\n${entries.join("\n") || "(空目录)"}` }],
          details: { kind: "dir", path: candidateReal, count: entries.length } as Record<string, unknown>
        };
      }
      if (st.size > QUICK_READ_MAX_BYTES) {
        throw new Error(`文件过大（${Math.round(st.size / 1024)} KB > 128 KB），请通过 task_dispatch 派发专职助手分段分析。`);
      }
      const raw = readFileSync(candidateReal, "utf8");
      const truncated = raw.length > QUICK_READ_MAX_CHARS;
      const body = truncated ? `${raw.slice(0, QUICK_READ_MAX_CHARS)}\n…（已截断，仅展示前 ${QUICK_READ_MAX_CHARS} 字）` : raw;
      return {
        content: [{ type: "text" as const, text: `文件 ${candidateReal}：\n${body}` }],
        details: { kind: "file", path: candidateReal, bytes: st.size, truncated } as Record<string, unknown>
      };
    }
  });
}

/**
 * Personal 模式主线会话的活动工具集：严格只保留轻量编排、派发、定时、记忆与按需视觉工具，
 * 屏蔽代码/Shell/浏览器/SSH/电脑控制/设计/MCP/团队/提问，确保前缀轻且总控不亲自卡死在重任务里。
 */
export function personalSessionToolNames(input: {
  personalTools: readonly ToolDefinition[];
  automationTools: readonly ToolDefinition[];
  memoryTools: readonly ToolDefinition[];
  historyTools?: readonly ToolDefinition[];
  visionTools: readonly ToolDefinition[];
  calendarTools?: readonly ToolDefinition[];
  quickReadTools?: readonly ToolDefinition[];
  includeVision: boolean;
  includeQuickRead?: boolean;
}): string[] {
  return [
    ...input.personalTools.map((tool) => tool.name),
    ...(input.includeQuickRead && input.quickReadTools ? input.quickReadTools.map((tool) => tool.name) : []),
    ...input.automationTools.map((tool) => tool.name),
    ...input.memoryTools.map((tool) => tool.name),
    ...(input.historyTools ? input.historyTools.map((tool) => tool.name) : []),
    ...(input.calendarTools ? input.calendarTools.map((tool) => tool.name) : []),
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
  /** 后台助手最后一条回复的截断预览（用于总控汇总与 IM 极简推送）。 */
  preview?: string;
  /** 后台助手最后一条完整原始回复文本（用于 `@助手` 直呼时原样呈现专职助手答复，不丢失格式或截断）。 */
  fullText?: string;
  error?: string;
  /** 后台助手通过 worker_report 声明的结构化结局。 */
  workerOutcome?: PersonalWorkerOutcome;
  /** 后台助手提出的待用户拍板问题（可中途触发，也可随结算触发）。 */
  humanQuestion?: string;
  questionOptions?: readonly string[];
  /** 后台退单重路由原因（workerOutcome === "handback"）。 */
  handbackReason?: string;
  /** 是否使用 Git Worktree 分支。 */
  worktreeBranch?: string;
}

/** 降噪判定：用户主动中止（aborted）或后台助手声明无需改动（dropped）时静默归档，不唤醒总控 LLM、不刷飞书。 */
export function shouldSkipPersonalCallback(input: Pick<PersonalTaskCallbackInput, "status" | "workerOutcome" | "humanQuestion">): boolean {
  if (input.humanQuestion?.trim()) return false;
  if (input.status === "aborted") return true;
  if (input.status === "ok" && input.workerOutcome === "dropped") return true;
  return false;
}

/**
 * 紧急直通判定：仅待用户拍板（humanQuestion）与退单重路由（handback）需要绕过批次等待立刻唤醒总控；
 * 普通成功与普通失败（error/blocked/partial）均参与批次汇聚，避免同类错误连环刷屏。
 */
export function isUrgentPersonalCallback(input: Pick<PersonalTaskCallbackInput, "workerOutcome" | "humanQuestion">): boolean {
  if (input.humanQuestion?.trim()) return true;
  return input.workerOutcome === "handback";
}

export interface PersonalBatchCallbackInput {
  kind: "final" | "progress";
  batchId?: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  aborted: number;
  items: PersonalTaskCallbackInput[];
  runningTasks?: Array<{ taskId: string; taskName: string; agentName: string; elapsedSec: number }>;
  queuedTasks?: Array<{ taskId: string; taskName: string; agentName: string }>;
}

function statusLabel(input: Pick<PersonalTaskCallbackInput, "status" | "workerOutcome" | "humanQuestion">): string {
  if (input.humanQuestion?.trim()) return "待拍板";
  if (input.workerOutcome === "handback") return "退单重路由";
  if (input.workerOutcome === "blocked") return "受阻";
  if (input.workerOutcome === "partial") return "半成品";
  if (input.workerOutcome === "dropped") return "无需改动";
  if (input.status === "ok") return "已完成";
  if (input.status === "aborted") return "已中止";
  return "执行失败";
}

/** 构造注入 Personal 主线会话的后台任务回执文本（供总控总结并汇报给用户）。 */
export function formatPersonalTaskCallbackPrompt(input: PersonalTaskCallbackInput): string {
  const wsName = basename(input.workspace) || input.workspace;
  const seconds = Math.max(0, Math.round(input.durationMs / 1000));
  const roundPart = input.round && input.round > 1 ? ` · 第 ${input.round} 轮` : "";
  const lines = [
    `[后台任务回报] ${input.taskName}（${statusLabel(input)}${roundPart}）`,
    `runId: ${input.runId} | taskId: ${input.taskId} | 助手: ${input.agentName} | 工作区: ${wsName} (${input.workspace}) | 耗时: ${seconds}s${input.worktreeBranch ? ` | 分支: ${input.worktreeBranch}` : ""}`
  ];
  if (input.humanQuestion?.trim()) {
    lines.push(`待拍板问题：${input.humanQuestion.trim()}`);
    if (input.questionOptions && input.questionOptions.length > 0) {
      lines.push(`候选项：${input.questionOptions.join(" / ")}`);
    }
  }
  if (input.handbackReason?.trim()) {
    lines.push(`退单原因：${input.handbackReason.trim()}`);
  }
  if (input.changedFiles && input.changedFiles.length > 0) {
    const shown = input.changedFiles.slice(0, 12).join(", ");
    lines.push(`改动文件（${input.changedFiles.length}）：${shown}${input.changedFiles.length > 12 ? " …" : ""}`);
  }
  if (input.error) lines.push(`失败原因：${input.error}`);
  if (input.preview) lines.push(`输出摘要：${input.preview}`);
  lines.push("");
  if (input.humanQuestion?.trim()) {
    lines.push("请向用户原样转述这个待拍板问题（不要替用户做技术决策）；用户答复后调用 task_followup 回传原任务。");
  } else if (input.workerOutcome === "handback") {
    lines.push("该任务被后台助手退单，请结合退单原因核对 roster_list，决定改派至正确工作区/助手或向用户确认。");
  } else if (input.status === "error" || input.workerOutcome === "blocked" || input.workerOutcome === "partial") {
    lines.push("请向用户简洁说明失败/未完成原因与当前进展（外部 IM 限 1–2 句）；若需继续或重试该任务，请优先调用 task_followup(runId/taskId) 在原会话续跑，避免重复 task_dispatch。");
  } else {
    lines.push("请向用户简洁汇报这次后台任务的结论与关键产物（外部 IM 限 1–2 句，不列冗长路径清单；如需细节可调 task_result）。");
  }
  return lines.join("\n");
}

const IM_PROACTIVE_PREVIEW_MAX = 140;

/** 构造外部 IM 极简主动通知正文（遵守「消耗最少人类注意力」原则：只说结论、产物计数与是否需人工行动，不堆长路径）。 */
export function formatPersonalProactiveNotice(input: PersonalTaskCallbackInput): { title: string; text: string; tone: "answer" | "error" | "neutral" } {
  const wsName = basename(input.workspace) || input.workspace;
  const label = statusLabel(input);
  const icon = input.humanQuestion?.trim()
    ? "❓"
    : input.workerOutcome === "handback"
      ? "↩️"
      : input.workerOutcome === "blocked" || input.workerOutcome === "partial"
        ? "⚠️"
        : input.status === "ok"
          ? "✅"
          : input.status === "aborted"
            ? "⏹"
            : "❌";
  const fileStat = input.changedFiles && input.changedFiles.length > 0 ? ` · 改动 ${input.changedFiles.length} 个文件` : "";
  const branchStat = input.worktreeBranch ? ` · \`${input.worktreeBranch}\`` : "";
  const lines = [
    `${icon} **${input.taskName}**（${label}）`,
    `${input.agentName} @ \`${wsName}\`${fileStat}${branchStat}`
  ];
  if (input.humanQuestion?.trim()) {
    lines.push(`需拍板：${clipText(input.humanQuestion, 180)}`);
    if (input.questionOptions && input.questionOptions.length > 0) {
      lines.push(`选项：${input.questionOptions.join(" / ")}`);
    }
  } else if (input.handbackReason?.trim()) {
    lines.push(`已退单重路由：${clipText(input.handbackReason, 140)}`);
  } else if (input.error) {
    lines.push(`原因：${clipText(input.error, IM_PROACTIVE_PREVIEW_MAX)}`);
  } else if (input.preview) {
    lines.push(clipText(input.preview, IM_PROACTIVE_PREVIEW_MAX));
  }
  const tone: "answer" | "error" | "neutral" =
    input.status === "error" || input.workerOutcome === "blocked"
      ? "error"
      : input.status === "aborted" || input.workerOutcome === "partial" || input.workerOutcome === "handback" || Boolean(input.humanQuestion)
        ? "neutral"
        : "answer";
  return {
    title: `Personal Agent · ${input.taskName}`,
    text: lines.join("\n"),
    tone
  };
}

function itemStatusIcon(input: Pick<PersonalTaskCallbackInput, "status" | "workerOutcome" | "humanQuestion">): string {
  if (input.humanQuestion?.trim()) return "❓";
  if (input.workerOutcome === "handback") return "↩️";
  if (input.workerOutcome === "blocked" || input.workerOutcome === "partial") return "⚠️";
  if (input.status === "ok") return "✅";
  if (input.status === "aborted") return "⏹";
  return "❌";
}

function formatBatchHeaderSummary(input: PersonalBatchCallbackInput): string {
  const runningCount = input.runningTasks?.length ?? 0;
  const queuedCount = input.queuedTasks?.length ?? 0;
  if (input.kind === "progress") {
    const parts = [`已完成 ${input.completed}/${input.total}`];
    if (runningCount > 0) parts.push(`运行中 ${runningCount}`);
    if (queuedCount > 0) parts.push(`排队 ${queuedCount}`);
    return `阶段进展（${parts.join(" · ")}）`;
  }
  const statParts: string[] = [];
  if (input.succeeded > 0) statParts.push(`成功 ${input.succeeded}`);
  if (input.failed > 0) statParts.push(`失败 ${input.failed}`);
  if (input.aborted > 0) statParts.push(`中止 ${input.aborted}`);
  const detail = statParts.length > 0 ? `：${statParts.join(" · ")}` : "";
  return `批次完成（共 ${input.total} 项${detail}）`;
}

/** 构造注入 Personal 主线会话的多任务汇聚回执文本（与 shared/personal.ts 批量胶囊解析一一对应）。 */
export function formatPersonalBatchCallbackPrompt(input: PersonalBatchCallbackInput): string {
  const prefix = input.kind === "progress" ? "[后台任务进度汇总]" : "[后台任务批量回报]";
  const lines: string[] = [`${prefix} ${formatBatchHeaderSummary(input)}`];

  if (input.items.length > 0) {
    lines.push(input.kind === "progress" ? `本阶段新完成（${input.items.length}）：` : `任务明细（${input.items.length}）：`);
    for (const item of input.items) {
      const wsName = basename(item.workspace) || item.workspace;
      const seconds = Math.max(0, Math.round(item.durationMs / 1000));
      const roundPart = item.round && item.round > 1 ? ` · 第 ${item.round} 轮` : "";
      const segments = [
        `${itemStatusIcon(item)} ${item.taskName}（${statusLabel(item)}${roundPart}）`,
        `助手: ${item.agentName}`,
        `工作区: ${wsName}`,
        `耗时: ${seconds}s`
      ];
      if (item.changedFiles && item.changedFiles.length > 0) {
        segments.push(`改动 ${item.changedFiles.length} 个文件`);
      }
      segments.push(`runId: ${item.runId}`, `taskId: ${item.taskId}`);
      lines.push(`- ${segments.join(" | ")}`);
      if (item.humanQuestion?.trim()) {
        const optPart = item.questionOptions?.length ? `（选项：${item.questionOptions.join(" / ")}）` : "";
        lines.push(`  待拍板：${clipText(item.humanQuestion, 220)}${optPart}`);
      } else if (item.handbackReason?.trim()) {
        lines.push(`  退单：${clipText(item.handbackReason, 180)}`);
      } else if (item.error) {
        lines.push(`  失败：${clipText(item.error, 200)}`);
      } else if (item.preview) {
        lines.push(`  摘要：${clipText(item.preview, 220)}`);
      }
    }
  }

  const running = input.runningTasks ?? [];
  const queued = input.queuedTasks ?? [];
  if (input.kind === "progress" && (running.length > 0 || queued.length > 0)) {
    lines.push("");
    if (running.length > 0) {
      const runningText = running.slice(0, 8).map((r) => `${r.taskName}（${r.agentName}，已运行 ${Math.max(0, Math.round(r.elapsedSec))}s）`).join("；");
      lines.push(`仍在执行（${running.length}）：${runningText}${running.length > 8 ? ` 等 ${running.length} 项` : ""}`);
    }
    if (queued.length > 0) {
      const queuedText = queued.slice(0, 6).map((q) => `${q.taskName}（${q.agentName}）`).join("；");
      lines.push(`排队等待（${queued.length}）：${queuedText}${queued.length > 6 ? ` 等 ${queued.length} 项` : ""}`);
    }
  }

  lines.push("");
  const hasQuestions = input.items.some((item) => Boolean(item.humanQuestion?.trim()));
  const hasHandbacks = input.items.some((item) => item.workerOutcome === "handback");
  if (hasQuestions) {
    lines.push("其中包含待拍板问题，请向用户原样转述并征求决定（不要替用户做技术决策）；用户答复后调用 task_followup 回传原任务。");
  } else if (hasHandbacks) {
    lines.push("其中包含退单任务，请核对 roster_list 决定改派至正确工作区/助手或向用户确认。");
  } else if (input.kind === "progress") {
    lines.push("请用 2–4 句极简告知用户当前整体进度与本阶段关键结论，不要逐条冗长展开（其余任务仍在后台运行）。");
  } else {
    lines.push("（如需单个任务完整输出请调 task_result(runId)）");
    lines.push("请向用户做一份结构化的全局汇总（按成功/异常分组呈现核心结论与关键产物），并明确指出需要人工介入或重试的项。");
  }
  return lines.join("\n");
}

/** 构造外部 IM 的多任务合并主动通知卡片（1 条汇总卡片替代 N 条刷屏推送）。 */
export function formatPersonalBatchProactiveNotice(
  input: PersonalBatchCallbackInput
): { title: string; text: string; tone: "answer" | "error" | "neutral" } {
  const header = formatBatchHeaderSummary(input);
  const lines: string[] = [
    `${input.kind === "progress" ? "⏳" : input.failed > 0 ? "⚠️" : "✅"} **${header}**`
  ];
  const shown = input.items.slice(0, 8);
  for (const item of shown) {
    const wsName = basename(item.workspace) || item.workspace;
    const summary = item.humanQuestion?.trim()
      ? `需拍板：${clipText(item.humanQuestion, 70)}`
      : item.error
        ? clipText(item.error, 70)
        : item.preview
          ? clipText(item.preview, 70)
          : statusLabel(item);
    lines.push(`- ${itemStatusIcon(item)} **${item.taskName}**（${item.agentName} @ \`${wsName}\`）：${summary}`);
  }
  if (input.items.length > shown.length) {
    lines.push(`- … 另有 ${input.items.length - shown.length} 项详见桌面端总控主线`);
  }
  const tone: "answer" | "error" | "neutral" =
    input.failed > 0 && input.succeeded === 0
      ? "error"
      : input.kind === "progress" || input.failed > 0 || input.items.some((item) => Boolean(item.humanQuestion?.trim()))
        ? "neutral"
        : "answer";
  return {
    title: input.kind === "progress" ? "Personal Agent · 后台进度汇总" : "Personal Agent · 批量任务汇总",
    text: lines.join("\n"),
    tone
  };
}
