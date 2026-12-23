import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarTodosPathFor, createCalendarTodoStore } from "./calendar-todo-store.js";
import { buildCalendarTodoTools } from "./calendar-todo-tools.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "pidesktop-calendar-todo-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("calendar-todo-store", () => {
  it("支持原子持久化 CRUD、排序和空串清空可选字段", () => {
    const file = calendarTodosPathFor(tempDir);
    const store = createCalendarTodoStore(file);

    const backlog = store.create({ title: "无日期事项", priority: "low" });
    const later = store.create({ title: "后天评审", dueDate: "2026-12-25", dueTime: "15:00", priority: "medium", workspace: "D:/repo/a", agentId: "dev" });
    const sooner = store.create({ title: "今天开发", dueDate: "2026-12-23", dueTime: "10:00", priority: "high", source: "ai" });

    expect(store.list().map((item) => item.id)).toEqual([sooner.id, later.id, backlog.id]);

    // 重新加载验证落盘
    const reloaded = createCalendarTodoStore(file);
    expect(reloaded.list()).toHaveLength(3);

    const updated = reloaded.update(later.id, { dueDate: "", dueTime: "", workspace: "", agentId: "", status: "done" });
    expect(updated?.dueDate).toBeUndefined();
    expect(updated?.dueTime).toBeUndefined();
    expect(updated?.workspace).toBeUndefined();
    expect(updated?.agentId).toBeUndefined();
    expect(updated?.completedAt).toBeTypeOf("number");
    // 已完成排在最后
    expect(reloaded.list().at(-1)?.id).toBe(later.id);

    expect(reloaded.remove(backlog.id)).toBe(true);
    expect(reloaded.remove("missing")).toBe(false);
    expect(reloaded.list()).toHaveLength(2);
  });

  it("拒绝非法日期或时间格式", () => {
    const store = createCalendarTodoStore(calendarTodosPathFor(tempDir));
    expect(() => store.create({ title: "bad", dueDate: "2026-02-31" })).toThrow("无效日期格式");
    expect(() => store.create({ title: "bad", dueTime: "25:00" })).toThrow("无效时间格式");
  });
});

describe("buildCalendarTodoTools", () => {
  it("支持 AI 执行 create / list / update / complete / delete 并触发 onChanged", async () => {
    const store = createCalendarTodoStore(calendarTodosPathFor(tempDir));
    const onChanged = vi.fn();
    const [tool] = buildCalendarTodoTools({ store, onChanged });
    const exec = (params: Record<string, unknown>) =>
      (tool as unknown as { execute: (id: string, p: Record<string, unknown>) => Promise<{ content: { text: string }[]; details: Record<string, unknown> }> }).execute("call-1", params);

    const created = await exec({
      action: "create",
      title: "周五发版演练",
      dueDate: "2026-12-25",
      dueTime: "15:00",
      priority: "high",
      agentId: "dev",
      workspace: "D:/repo/a"
    });
    const id = String(created.details.id);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(store.list()[0]?.source).toBe("ai");

    const listed = await exec({ action: "list", fromDate: "2026-12-24", toDate: "2026-12-26" });
    expect(listed.content[0]?.text).toContain("周五发版演练");

    await exec({ action: "update", id, dueDate: "2026-12-26" });
    expect(store.list()[0]?.dueDate).toBe("2026-12-26");

    await exec({ action: "complete", id });
    expect(store.list()[0]?.status).toBe("done");

    const filteredDone = await exec({ action: "list" });
    expect(filteredDone.details.count).toBe(0);

    await exec({ action: "delete", id });
    expect(store.list()).toHaveLength(0);
    expect(onChanged).toHaveBeenCalledTimes(4);
  });
});
