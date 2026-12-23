import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { normalizeDueTime, parseDateKey } from "../shared/calendar-todo.js";
import type {
  CalendarTodo,
  CalendarTodoCreateInput,
  CalendarTodoPatch,
  CalendarTodoPriority,
  CalendarTodoStatus
} from "../shared/protocol.js";

const MAX_CALENDAR_TODOS = 500;
const MAX_TITLE_LENGTH = 200;
const MAX_NOTE_LENGTH = 2000;

export function calendarTodosPathFor(agentDir: string): string {
  return join(agentDir, "pidesktop-calendar-todos.json");
}

const PRIORITY_RANK: Record<CalendarTodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2
};

function normalizePriority(value: unknown): CalendarTodoPriority {
  return value === "high" || value === "low" || value === "medium" ? value : "medium";
}

function normalizeStatus(value: unknown): CalendarTodoStatus {
  return value === "done" ? "done" : "todo";
}

function sortTodos(items: readonly CalendarTodo[]): CalendarTodo[] {
  return [...items].sort((left, right) => {
    if (left.status !== right.status) return left.status === "todo" ? -1 : 1;
    const leftHasDate = Boolean(left.dueDate);
    const rightHasDate = Boolean(right.dueDate);
    if (leftHasDate !== rightHasDate) return leftHasDate ? -1 : 1;
    if (left.dueDate && right.dueDate && left.dueDate !== right.dueDate) {
      return left.dueDate.localeCompare(right.dueDate);
    }
    const leftTime = left.dueTime ?? "99:99";
    const rightTime = right.dueTime ?? "99:99";
    if (leftTime !== rightTime) return leftTime.localeCompare(rightTime);
    const prioDiff = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
    if (prioDiff !== 0) return prioDiff;
    return right.createdAt - left.createdAt;
  });
}

function sanitizeStored(raw: unknown): CalendarTodo[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarTodo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<CalendarTodo>;
    if (typeof entry.id !== "string" || !entry.id.trim()) continue;
    if (typeof entry.title !== "string" || !entry.title.trim()) continue;
    const dueDate = typeof entry.dueDate === "string" && parseDateKey(entry.dueDate) ? entry.dueDate.trim() : undefined;
    const dueTime = typeof entry.dueTime === "string" ? normalizeDueTime(entry.dueTime) : undefined;
    out.push({
      id: entry.id.trim(),
      title: entry.title.trim().slice(0, MAX_TITLE_LENGTH),
      ...(dueDate ? { dueDate } : {}),
      ...(dueTime ? { dueTime } : {}),
      priority: normalizePriority(entry.priority),
      status: normalizeStatus(entry.status),
      ...(typeof entry.workspace === "string" && entry.workspace.trim() ? { workspace: entry.workspace.trim() } : {}),
      ...(typeof entry.agentId === "string" && entry.agentId.trim() ? { agentId: entry.agentId.trim() } : {}),
      ...(typeof entry.note === "string" && entry.note.trim() ? { note: entry.note.trim().slice(0, MAX_NOTE_LENGTH) } : {}),
      source: entry.source === "ai" ? "ai" : "manual",
      createdAt: typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
      updatedAt: typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      ...(typeof entry.completedAt === "number" && Number.isFinite(entry.completedAt) ? { completedAt: entry.completedAt } : {})
    });
  }
  return sortTodos(out).slice(0, MAX_CALENDAR_TODOS);
}

export interface CalendarTodoStore {
  list(): CalendarTodo[];
  create(input: CalendarTodoCreateInput): CalendarTodo;
  update(id: string, patch: CalendarTodoPatch): CalendarTodo | undefined;
  remove(id: string): boolean;
}

export function createCalendarTodoStore(filePath: string): CalendarTodoStore {
  let cache: CalendarTodo[] | undefined;

  function load(): CalendarTodo[] {
    if (cache) return cache;
    try {
      if (!existsSync(filePath)) {
        cache = [];
        return cache;
      }
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      cache = sanitizeStored(parsed);
      return cache;
    } catch {
      cache = [];
      return cache;
    }
  }

  function persist(items: CalendarTodo[]): void {
    const sorted = sortTodos(items).slice(0, MAX_CALENDAR_TODOS);
    cache = sorted;
    mkdirSync(dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, JSON.stringify(sorted, null, 2), "utf8");
    renameSync(temp, filePath);
  }

  return {
    list() {
      return load().map((item) => ({ ...item }));
    },
    create(input) {
      const title = input.title.trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) throw new Error("待办标题不能为空");
      const dueDate = input.dueDate?.trim()
        ? (parseDateKey(input.dueDate) ? input.dueDate.trim() : undefined)
        : undefined;
      if (input.dueDate?.trim() && !dueDate) {
        throw new Error(`无效日期格式：${input.dueDate}（请使用 YYYY-MM-DD）`);
      }
      const dueTime = input.dueTime?.trim() ? normalizeDueTime(input.dueTime) : undefined;
      if (input.dueTime?.trim() && !dueTime) {
        throw new Error(`无效时间格式：${input.dueTime}（请使用 HH:mm）`);
      }
      const now = Date.now();
      const item: CalendarTodo = {
        id: `ct-${randomUUID().slice(0, 8)}`,
        title,
        ...(dueDate ? { dueDate } : {}),
        ...(dueTime ? { dueTime } : {}),
        priority: normalizePriority(input.priority),
        status: "todo",
        ...(input.workspace?.trim() ? { workspace: input.workspace.trim() } : {}),
        ...(input.agentId?.trim() ? { agentId: input.agentId.trim() } : {}),
        ...(input.note?.trim() ? { note: input.note.trim().slice(0, MAX_NOTE_LENGTH) } : {}),
        source: input.source === "ai" ? "ai" : "manual",
        createdAt: now,
        updatedAt: now
      };
      persist([...load(), item]);
      return { ...item };
    },
    update(id, patch) {
      const items = load();
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) return undefined;
      const current = items[index]!;
      const next: CalendarTodo = { ...current, updatedAt: Date.now() };

      if (patch.title !== undefined) {
        const title = patch.title.trim().slice(0, MAX_TITLE_LENGTH);
        if (!title) throw new Error("待办标题不能为空");
        next.title = title;
      }
      if (patch.dueDate !== undefined) {
        const raw = patch.dueDate.trim();
        if (!raw) delete next.dueDate;
        else if (parseDateKey(raw)) next.dueDate = raw;
        else throw new Error(`无效日期格式：${patch.dueDate}（请使用 YYYY-MM-DD）`);
      }
      if (patch.dueTime !== undefined) {
        const raw = patch.dueTime.trim();
        if (!raw) delete next.dueTime;
        else {
          const time = normalizeDueTime(raw);
          if (!time) throw new Error(`无效时间格式：${patch.dueTime}（请使用 HH:mm）`);
          next.dueTime = time;
        }
      }
      if (patch.priority !== undefined) {
        next.priority = normalizePriority(patch.priority);
      }
      if (patch.status !== undefined) {
        next.status = normalizeStatus(patch.status);
        if (next.status === "done") next.completedAt = current.completedAt ?? Date.now();
        else delete next.completedAt;
      }
      if (patch.workspace !== undefined) {
        const raw = patch.workspace.trim();
        if (!raw) delete next.workspace;
        else next.workspace = raw;
      }
      if (patch.agentId !== undefined) {
        const raw = patch.agentId.trim();
        if (!raw) delete next.agentId;
        else next.agentId = raw;
      }
      if (patch.note !== undefined) {
        const raw = patch.note.trim().slice(0, MAX_NOTE_LENGTH);
        if (!raw) delete next.note;
        else next.note = raw;
      }

      const copy = [...items];
      copy[index] = next;
      persist(copy);
      return { ...next };
    },
    remove(id) {
      const items = load();
      const filtered = items.filter((item) => item.id !== id);
      if (filtered.length === items.length) return false;
      persist(filtered);
      return true;
    }
  };
}
