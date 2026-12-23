import type { AutomationConfig, AutomationQueueState, AutomationRunRecord, AutomationTask, CalendarTodo, CommandSummary, GalleryApp, HookSummary, McpServerSummary, MemoryEntry, PersonalRuntimeStatus, ResourceCatalog, SkillSummary, SubagentDefinition, Todo } from "../shared/protocol.js";

/**
 * The resource catalog is now a thin aggregate over the self-built capability
 * providers (own MCP client, own Skill discovery, own Todo store). Pi's
 * extension/package plumbing has been removed, so there is no longer any
 * trust/approval layer here — every entry comes from app-owned sources.
 */

export interface ResourceCatalogInput {
  skills?: SkillSummary[];
  /** 跨已知工作区汇总的全量 Skill（供设置页展示与配置；不污染当前工作区 `/` 菜单）。 */
  allSkills?: SkillSummary[];
  commands?: CommandSummary[];
  mcpServers?: McpServerSummary[];
  todos?: Todo[];
  /** 全局跨会话的日历与个人待办。 */
  calendarTodos?: CalendarTodo[];
  /** 激活助手的记忆主题摘要（面板治理视图，不经工作区过滤；正文按需读）。 */
  memory?: MemoryEntry[];
  /** 双作用域合并后的自定义子智能体定义（项目覆盖全局）。 */
  subagents?: SubagentDefinition[];
  /** 双作用域合并后的钩子规则（项目覆盖全局）。 */
  hooks?: HookSummary[];
  /** 钩子总开关（settings.hooks 的实时投影）。 */
  hooksEnabled?: boolean;
  /** 全部角色的自动化任务（设置页「自动化任务」列表）。 */
  automation?: AutomationTask[];
  /** 全角色自动化运行历史。 */
  automationRuns?: AutomationRunRecord[];
  /** 自动化工作台全局策略。 */
  automationConfig?: AutomationConfig;
  /** 自动化调度器实时队列状态。 */
  automationQueue?: AutomationQueueState;
  /** 个人总控运行态（暂停态 / 失败回报数 / 观察建议）。 */
  personalStatus?: PersonalRuntimeStatus;
  /** 作品清单（全局跨工作区；bootstrap 初始注入，见 ResourceCatalog.gallery 注释）。 */
  gallery?: GalleryApp[];
  diagnostics?: string[];
}

export const emptyResourceCatalog: ResourceCatalog = {
  skills: [],
  commands: [],
  mcpServers: [],
  todos: [],
  memory: [],
  subagents: [],
  hooks: [],
  hooksEnabled: true,
  automation: [],
  automationRuns: [],
  gallery: [],
  diagnostics: []
};

export function buildResourceCatalog(input: ResourceCatalogInput): ResourceCatalog {
  return {
    skills: input.skills ? structuredClone(input.skills) : [],
    ...(input.allSkills ? { allSkills: structuredClone(input.allSkills) } : {}),
    commands: input.commands ? structuredClone(input.commands) : [],
    mcpServers: input.mcpServers ? structuredClone(input.mcpServers) : [],
    todos: input.todos ? structuredClone(input.todos) : [],
    ...(input.calendarTodos ? { calendarTodos: structuredClone(input.calendarTodos) } : {}),
    memory: input.memory ? structuredClone(input.memory) : [],
    subagents: input.subagents ? structuredClone(input.subagents) : [],
    hooks: input.hooks ? structuredClone(input.hooks) : [],
    hooksEnabled: input.hooksEnabled !== false,
    automation: input.automation ? structuredClone(input.automation) : [],
    automationRuns: input.automationRuns ? structuredClone(input.automationRuns) : [],
    ...(input.automationConfig ? { automationConfig: structuredClone(input.automationConfig) } : {}),
    ...(input.automationQueue ? { automationQueue: structuredClone(input.automationQueue) } : {}),
    ...(input.personalStatus ? { personalStatus: structuredClone(input.personalStatus) } : {}),
    gallery: input.gallery ? structuredClone(input.gallery) : [],
    diagnostics: input.diagnostics ? [...input.diagnostics] : []
  };
}
