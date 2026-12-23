import { Type } from "typebox";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { CalendarTodo, CalendarTodoPriority } from "../shared/protocol.js";
import type { CalendarTodoStore } from "./calendar-todo-store.js";

export interface CalendarTodoToolContext {
  store: CalendarTodoStore;
  /** 写操作后广播最新全量列表给渲染端。 */
  onChanged(): void;
  /** 当前会话默认关联工作区（create 未传 workspace 时不强绑，留作可选）。 */
  isEnabled?(): boolean;
}

const MAX_LIST_RESULTS = 40;

function formatTodoLine(todo: CalendarTodo): string {
  const status = todo.status === "done" ? "[x]" : "[ ]";
  const when = todo.dueDate
    ? `${todo.dueDate}${todo.dueTime ? ` ${todo.dueTime}` : ""}`
    : "未排期";
  const extras = [
    todo.priority === "high" ? "高优" : todo.priority === "low" ? "低优" : "",
    todo.workspace ? `工作区:${todo.workspace}` : "",
    todo.agentId ? `助手:${todo.agentId}` : ""
  ].filter(Boolean);
  return `${status} ${todo.id} · ${when} · ${todo.title}${extras.length ? `（${extras.join(" · ")}）` : ""}`;
}

export function buildCalendarTodoTools(ctx: CalendarTodoToolContext): ToolDefinition[] {
  return [
    defineTool({
      name: "calendar_todo",
      label: "日历待办",
      description: "读写用户的全局日历与个人 Todo（支持 action: list / create / update / complete / delete）。",
      promptSnippet: "calendar_todo: 管理用户的日历日程与个人待办（list/create/update/complete/delete）",
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("list"),
          Type.Literal("create"),
          Type.Literal("update"),
          Type.Literal("complete"),
          Type.Literal("delete")
        ], { description: "操作类型" }),
        id: Type.Optional(Type.String({ description: "目标 Todo id（update/complete/delete 必填）" })),
        title: Type.Optional(Type.String({ description: "待办标题（create 必填）" })),
        dueDate: Type.Optional(Type.String({ description: "本地日期 YYYY-MM-DD（空串清空为未排期）" })),
        dueTime: Type.Optional(Type.String({ description: "可选时间 HH:mm（空串清空）" })),
        priority: Type.Optional(Type.Union([
          Type.Literal("low"),
          Type.Literal("medium"),
          Type.Literal("high")
        ], { description: "优先级，默认 medium" })),
        workspace: Type.Optional(Type.String({ description: "可选关联工作区路径（空串清空）" })),
        agentId: Type.Optional(Type.String({ description: "可选关联助手 id（空串清空）" })),
        note: Type.Optional(Type.String({ description: "可选备注说明" })),
        fromDate: Type.Optional(Type.String({ description: "list 起始日期 YYYY-MM-DD" })),
        toDate: Type.Optional(Type.String({ description: "list 结束日期 YYYY-MM-DD" })),
        includeDone: Type.Optional(Type.Boolean({ description: "list 是否包含已完成项（默认 false）" }))
      }),
      execute: async (_toolCallId, params) => {
        if (ctx.isEnabled && !ctx.isEnabled()) {
          throw new Error("当前助手已关闭「日历与个人待办」工具。");
        }
        const action = params.action;
        if (action === "list") {
          const all = ctx.store.list();
          const filtered = all.filter((item) => {
            if (!params.includeDone && item.status === "done") return false;
            if (params.fromDate && (!item.dueDate || item.dueDate < params.fromDate)) return false;
            if (params.toDate && (!item.dueDate || item.dueDate > params.toDate)) return false;
            return true;
          });
          const sliced = filtered.slice(0, MAX_LIST_RESULTS);
          const summary = sliced.length === 0
            ? "当前筛选条件下没有个人 Todo。"
            : [
                ...sliced.map(formatTodoLine),
                ...(filtered.length > sliced.length ? [`… 其余 ${filtered.length - sliced.length} 条已省略，请缩小日期范围。`] : [])
              ].join("\n");
          return {
            content: [{ type: "text" as const, text: summary }],
            details: { action: "list", count: filtered.length } as { action: string; count?: number; id?: string }
          };
        }

        if (action === "create") {
          if (!params.title?.trim()) throw new Error("create 操作必须提供 title");
          const created = ctx.store.create({
            title: params.title,
            ...(params.dueDate !== undefined ? { dueDate: params.dueDate } : {}),
            ...(params.dueTime !== undefined ? { dueTime: params.dueTime } : {}),
            ...(params.priority ? { priority: params.priority as CalendarTodoPriority } : {}),
            ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
            ...(params.agentId !== undefined ? { agentId: params.agentId } : {}),
            ...(params.note !== undefined ? { note: params.note } : {}),
            source: "ai"
          });
          ctx.onChanged();
          return {
            content: [{ type: "text" as const, text: `已创建个人 Todo：${formatTodoLine(created)}` }],
            details: { action: "create", id: created.id } as { action: string; count?: number; id?: string }
          };
        }

        if (!params.id?.trim()) throw new Error(`${action} 操作必须提供 id`);
        const id = params.id.trim();

        if (action === "complete") {
          const updated = ctx.store.update(id, { status: "done" });
          if (!updated) throw new Error(`未找到 Todo：${id}`);
          ctx.onChanged();
          return {
            content: [{ type: "text" as const, text: `已标记完成：${formatTodoLine(updated)}` }],
            details: { action: "complete", id: updated.id } as { action: string; count?: number; id?: string }
          };
        }

        if (action === "update") {
          const updated = ctx.store.update(id, {
            ...(params.title !== undefined ? { title: params.title } : {}),
            ...(params.dueDate !== undefined ? { dueDate: params.dueDate } : {}),
            ...(params.dueTime !== undefined ? { dueTime: params.dueTime } : {}),
            ...(params.priority !== undefined ? { priority: params.priority as CalendarTodoPriority } : {}),
            ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
            ...(params.agentId !== undefined ? { agentId: params.agentId } : {}),
            ...(params.note !== undefined ? { note: params.note } : {})
          });
          if (!updated) throw new Error(`未找到 Todo：${id}`);
          ctx.onChanged();
          return {
            content: [{ type: "text" as const, text: `已更新 Todo：${formatTodoLine(updated)}` }],
            details: { action: "update", id: updated.id } as { action: string; count?: number; id?: string }
          };
        }

        const removed = ctx.store.remove(id);
        if (!removed) throw new Error(`未找到 Todo：${id}`);
        ctx.onChanged();
        return {
          content: [{ type: "text" as const, text: `已删除 Todo：${id}` }],
          details: { action: "delete", id } as { action: string; count?: number; id?: string }
        };
      }
    })
  ];
}
