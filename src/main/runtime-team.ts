/**
 * 团队能力的工具面：九个 `team_*` 工具，纯构建器（只做参数校验与调用
 * `TeamService`），与 runtime-todo / runtime-computer 同款分层。
 *
 * 角色纪律：Lead 拿到 spawn/interrupt + 全部协作工具；teammate 只拿
 * send/list/wait/task_*（不能创建成员、不能中断别人）。运行时会再校验一次，
 * 工具可见性只是省 token 的第一道门。
 *
 * 停止按成员名或任务 id（二选一）：任务绑定在 spawn/send 上以可选 task_id 显式建立，
 * 让「按任务停止」有明确归属；未绑定/已完成/无活跃执行时如实回报，不误停别人。
 *
 * 协作纪律写在 `team_list` 的 promptGuidelines 上（Pi 只把**激活工具**的
 * guidelines 追加进系统提示词）：团队模式关闭时零成本；开启时每个成员各一份，
 * 但不改动 Lead 的固定系统提示词，前缀缓存只在开关切换那一次失效。
 */

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AccessMode } from "../shared/protocol.js";
import {
  type TeamMembership,
  type TeamService,
  type TeamWaitOptions
} from "./team-contract.js";
import { TEAM_WAIT_DEFAULT_MS } from "./team-store.js";
import type { TeamTaskAction, TeamTaskMutation } from "./team-tasks.js";

function json(value: unknown): { content: { type: "text"; text: string }[]; details: unknown } {
  return { content: [{ type: "text", text: JSON.stringify(value) }], details: value };
}

const TEAM_POLICY_GUIDELINES = [
  "职责分工：Team Lead 专注规划、拆共享任务板、按角色选用 subagent 派发实现/测试/审查成员与最终验收，避免亲自下场写大段代码；创建 Pi 成员时应指定 subagent（或显式 model），避免无意继承昂贵的 Lead 模型。",
  "团队成员共享同一工作区，文件改动对所有成员立即可见；把写入工作拆成互不重叠的范围，最终 diff 由 Team Lead 检查。",
  "只有 Team Lead 能创建或中断成员；成员名字永久占用，创建失败也不复用。需要限制某成员权限（如硬只读）时用 access_mode_cap。",
  "team_send 发给 running 成员会在其最近步骤边界送达；发给 inactive 成员会唤醒或冷恢复它。成功只代表投递到收件箱，不代表已处理。",
  "先 team_list 再 team_wait；并行派发多名成员后可用 team_wait(mode=\"all\") 一次性等齐（失败/卡点/待审批/用户输入仍会立即唤醒），不要短超时轮询；超时、准备纠偏/停止、或结算截断时用 team_list(member=\"<名>\") 查任务进度、近期指令与完整报告。",
  "任务板用 revision 做 compare-and-set：先 team_task_get，再用最新 revision 更新；write_scopes 只做重叠告警，不是文件锁。",
  "分派需要精确追踪的任务时，用 spawn/send 的 task_id 把任务板 id 与这次成员回合绑定；之后 team_interrupt 可按 name 或 task_id 停止（二选一）。",
  "一次性拿结果的独立子任务用 delegate_agent（支持 resumeSessionId 续聊返工）；需要跨轮续存、互发消息或共享任务板时用 team_*。"
];

/**
 * 构建一个成员可用的团队工具集。
 * @param service - 该团队的运行时（Lead 与全部成员共享同一个实例）。
 * @param membership - 工具所属成员的身份（闭包捕获，不来自模型参数）。
 */
export function createTeamTools(service: TeamService, membership: TeamMembership): ToolDefinition[] {
  const isLead = membership.role === "lead";
  const tools: ToolDefinition[] = [];

  if (isLead) {
    tools.push(defineTool({
      name: "team_spawn",
      label: "创建团队成员",
      description: "创建常驻团队成员（共享工作区）并开始执行 prompt（仅 Lead）。Pi 成员需传 subagent（复用人设/模型/工具）或显式 model；backend=\"codex\"/\"antigravity\" 派给外部 CLI。名字小写 kebab-case 且永不复用。可用 task_id 绑定任务、access_mode_cap 收紧权限上限。",
      promptSnippet: "team_spawn: 创建有名字的常驻团队成员（仅 Lead）",
      parameters: Type.Object({
        name: Type.String({ description: "唯一小写 kebab-case 成员名（≤64 字符，非 lead）" }),
        description: Type.String({ description: "职责简述（≤200 字符）" }),
        prompt: Type.String({ description: "自包含初始任务（成员看不到 Lead 历史）" }),
        task_id: Type.Optional(Type.String({ description: "可选：绑定的共享任务 id（每次只绑一个）" })),
        subagent: Type.Optional(Type.String({ description: "可选：自定义子智能体名称或 id" })),
        model: Type.Optional(Type.String({ description: "可选：provider/id 覆写 Pi 成员模型" })),
        access_mode_cap: Type.Optional(Type.Union([
          Type.Literal("read-only"),
          Type.Literal("ask"),
          Type.Literal("workspace"),
          Type.Literal("full")
        ], { description: "可选：成员权限上限（与 Lead 模式取严）" })),
        backend: Type.Optional(Type.Union([
          Type.Literal("codex"),
          Type.Literal("antigravity")
        ], { description: "可选：外部 CLI 运行时（codex / antigravity）" }))
      }),
      execute: async (_toolCallId, params, signal) => {
        const args = params as {
          name: string;
          description: string;
          prompt: string;
          task_id?: string;
          subagent?: string;
          model?: string;
          access_mode_cap?: AccessMode;
          backend?: "codex" | "antigravity";
        };
        return json(await service.spawn(membership, {
          name: args.name,
          description: args.description,
          prompt: args.prompt,
          ...(args.task_id === undefined ? {} : { taskId: args.task_id }),
          ...(args.subagent === undefined ? {} : { subagent: args.subagent }),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(args.access_mode_cap === undefined ? {} : { accessModeCap: args.access_mode_cap }),
          ...(args.backend === undefined ? {} : { backend: args.backend })
        }, signal));
      }
    }));

    tools.push(defineTool({
      name: "team_interrupt",
      label: "停止团队成员",
      description: "停止成员当前回合（仅 Lead）：按 name 或 task_id 二选一。清排队指令与待审批，保留任务归属与产物（可 reassign）。成员不删除，之后可 team_send 唤醒。",
      parameters: Type.Object({
        name: Type.Optional(Type.String({ description: "成员名；与 task_id 二选一" })),
        task_id: Type.Optional(Type.String({ description: "已绑定的共享任务 id；与 name 二选一" }))
      }),
      execute: (_toolCallId, params) => {
        const args = params as { name?: string; task_id?: string };
        return Promise.resolve(json(service.interrupt(membership, {
          ...(args.name === undefined ? {} : { name: args.name }),
          ...(args.task_id === undefined ? {} : { taskId: args.task_id })
        })));
      }
    }));
  }

  tools.push(defineTool({
    name: "team_send",
    label: "给团队成员发消息",
    description: "点对点发消息给成员或 lead（≤64KB）。running 目标在步骤边界送达，inactive 目标唤醒/冷恢复。成功只代表送达收件箱。可带 task_id 绑定本次任务。",
    promptSnippet: "team_send: 给成员或 Lead 发一条点对点消息",
    parameters: Type.Object({
      target: Type.String({ description: "成员名或 lead" }),
      message: Type.String({ description: "自包含的消息正文" }),
      task_id: Type.Optional(Type.String({ description: "可选：绑定的任务 id（仅 target 为成员）" }))
    }),
    execute: async (_toolCallId, params, signal) => {
      const args = params as { target: string; message: string; task_id?: string };
      return json(await service.send(membership, args.target, args.message, signal, args.task_id));
    }
  }));

  tools.push(defineTool({
    name: "team_list",
    label: "列出团队成员",
    description: "列出成员状态、当前任务与实时进度；传 member 详查其任务清单、最近指令轨迹与报告。",
    promptSnippet: "team_list: 查看团队成员进度、指令轨迹与完整报告",
    promptGuidelines: TEAM_POLICY_GUIDELINES,
    parameters: Type.Object({
      member: Type.Optional(Type.String({ description: "可选：指定成员名以查看任务进度、近期指令与报告" }))
    }),
    execute: (_toolCallId, params) => {
      const args = (params ?? {}) as { member?: string };
      if (typeof args.member === "string" && args.member.trim()) {
        return Promise.resolve(json(service.readReport(membership, args.member.trim())));
      }
      const backends = service.backends();
      return Promise.resolve(json({ members: service.list(membership), ...(backends.length > 0 ? { backends } : {}) }));
    }
  }));

  tools.push(defineTool({
    name: "team_wait",
    label: "等待团队变化",
    description: "等待团队变化，返回 settlements、pendingApprovals、userInput；超时附带活跃成员进度 active。无活跃目标立刻返回 noProgress。",
    promptSnippet: "team_wait: 等团队变化或全部目标完成",
    parameters: Type.Object({
      timeout_ms: Type.Optional(Type.Integer({ minimum: 10_000, maximum: 3_600_000, description: "超时毫秒（10000–3600000，默认 180000）" })),
      mode: Type.Optional(Type.Union([
        Type.Literal("any"),
        Type.Literal("all")
      ], { description: "any（默认）= 任一变化即醒；all = 等目标全部完成（失败/待审批/用户输入仍提前醒）" })),
      targets: Type.Optional(Type.Array(Type.String(), { description: "可选：只等指定成员名；缺省等全部同伴" }))
    }),
    execute: async (_toolCallId, params, signal) => {
      const args = (params ?? {}) as { timeout_ms?: number; mode?: "any" | "all"; targets?: string[] };
      const options: TeamWaitOptions | undefined = args.mode !== undefined || args.targets !== undefined
        ? {
          ...(args.mode === undefined ? {} : { mode: args.mode }),
          ...(args.targets === undefined ? {} : { targets: args.targets })
        }
        : undefined;
      return json(await service.wait(membership, args.timeout_ms ?? TEAM_WAIT_DEFAULT_MS, signal ?? new AbortController().signal, options));
    }
  }));

  tools.push(defineTool({
    name: "team_task_create",
    label: "创建共享任务",
    description: "创建无主 pending 任务。blocked_by 为 DAG 前置依赖；write_scopes 为相对路径范围（重叠仅告警）。",
    parameters: Type.Object({
      subject: Type.String({ description: "标题（≤200 字符）" }),
      description: Type.String({ description: "完整任务说明与验收标准" }),
      blocked_by: Type.Optional(Type.Array(Type.String(), { description: "前置任务 id" })),
      write_scopes: Type.Optional(Type.Array(Type.String(), { description: "相对写入文件/目录前缀" }))
    }),
    execute: async (_toolCallId, params) => {
      const args = params as { subject: string; description: string; blocked_by?: string[]; write_scopes?: string[] };
      return json(await service.createTask(membership, {
        subject: args.subject,
        description: args.description,
        ...(args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by }),
        ...(args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes })
      }));
    }
  }));

  tools.push(defineTool({
    name: "team_task_list",
    label: "列出共享任务",
    description: "列出共享任务（含 owner、revision、依赖、ready 与范围告警）。",
    parameters: Type.Object({
      status: Type.Optional(Type.Union([
        Type.Literal("pending"),
        Type.Literal("in_progress"),
        Type.Literal("completed")
      ], { description: "状态过滤" })),
      owner: Type.Optional(Type.String({ description: "成员名 / lead / unowned" })),
      ready: Type.Optional(Type.Boolean({ description: "就绪过滤" })),
      cursor: Type.Optional(Type.Integer({ minimum: 0, description: "偏移（默认 0）" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "条数（默认 50）" }))
    }),
    execute: (_toolCallId, params) => {
      const args = params as { status?: "pending" | "in_progress" | "completed"; owner?: string; ready?: boolean; cursor?: number; limit?: number };
      return Promise.resolve(json(service.listTasks(membership, {
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.owner === undefined ? {} : { owner: args.owner }),
        ...(args.ready === undefined ? {} : { ready: args.ready }),
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        ...(args.limit === undefined ? {} : { limit: args.limit })
      })));
    }
  }));

  tools.push(defineTool({
    name: "team_task_get",
    label: "读取共享任务",
    description: "读取单条任务最新完整值（含 revision），修改前先读。",
    parameters: Type.Object({
      task_id: Type.String({ description: "任务 id（如 task-3）" })
    }),
    execute: (_toolCallId, params) => {
      const args = params as { task_id: string };
      return Promise.resolve(json(service.getTask(membership, args.task_id)));
    }
  }));

  tools.push(defineTool({
    name: "team_task_update",
    label: "更新共享任务",
    description: "基于 expected_revision 做 CAS 更新（过期拒绝）。reassign 仅 Lead 可用；delete 拒绝被依赖的任务。",
    parameters: Type.Object({
      task_id: Type.String({ description: "任务 id" }),
      expected_revision: Type.Integer({ minimum: 1, description: "当前 revision" }),
      action: Type.Union([
        Type.Literal("claim"),
        Type.Literal("release"),
        Type.Literal("edit"),
        Type.Literal("set_dependencies"),
        Type.Literal("complete"),
        Type.Literal("reopen"),
        Type.Literal("reassign"),
        Type.Literal("delete")
      ], { description: "任务动作" }),
      subject: Type.Optional(Type.String({ description: "edit：新标题" })),
      description: Type.Optional(Type.String({ description: "edit：新说明" })),
      blocked_by: Type.Optional(Type.Array(Type.String(), { description: "set_dependencies：完整依赖列表" })),
      write_scopes: Type.Optional(Type.Array(Type.String(), { description: "edit：新写入范围" })),
      owner: Type.Optional(Type.String({ description: "reassign：成员名/lead/unowned" }))
    }),
    execute: async (_toolCallId, params) => {
      const args = params as {
        task_id: string;
        expected_revision: number;
        action: TeamTaskAction;
        subject?: string;
        description?: string;
        blocked_by?: string[];
        write_scopes?: string[];
        owner?: string;
      };
      const mutation: TeamTaskMutation = {
        taskId: args.task_id,
        expectedRevision: args.expected_revision,
        action: args.action,
        ...(args.subject === undefined ? {} : { subject: args.subject }),
        ...(args.description === undefined ? {} : { description: args.description }),
        ...(args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by }),
        ...(args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes }),
        ...(args.owner === undefined ? {} : { owner: args.owner })
      };
      return json(await service.updateTask(membership, mutation));
    }
  }));

  return tools;
}
