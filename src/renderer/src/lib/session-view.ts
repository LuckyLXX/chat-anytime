import type { SessionSummary } from "../../../shared/protocol";
import { isAutomationSessionSummary, isPersonalSessionSummary } from "../../../shared/session-origin";

/**
 * 话题侧栏的两个视图：全部（未归档）与已归档。
 *
 * 归档是**软归档**：会话文件与 sidecar 都留在原处，只是默认不进话题列表；
 * 判定字段由主进程每轮 `refreshSessions` 从 `settings.archivedSessionPaths`
 * 计算（见 `src/main/session-scope.ts` 的 `isSessionArchived`）。这里只做
 * 渲染端的纯投影与选择集运算，便于单测。
 */
export type SessionView = "active" | "archived";

/** 话题列表的过滤选项：自动化运行会话默认隐藏；Personal 会话在工作台默认隔离（单独列于 Personal 侧栏）。 */
export interface SessionViewOptions {
  showAutomation?: boolean;
  /**
   * Personal 会话隔离口径：
   * - `"exclude"`（缺省，工作台列表）：排除 Personal 会话；
   * - `"only"`（Personal 模式独立列表）：只保留 Personal 会话；
   * - `"include"`：两类同时保留。
   */
  personal?: "exclude" | "only" | "include";
  mainSessionPath?: string;
}

function visibleInView(session: SessionSummary, view: SessionView, options: SessionViewOptions): boolean {
  if (view === "archived" ? session.archived !== true : session.archived === true) return false;
  const personalScope = options.personal ?? "exclude";
  const personal = isPersonalSessionSummary(session, options.mainSessionPath);
  if (personalScope === "exclude" && personal) return false;
  if (personalScope === "only" && !personal) return false;
  if (personalScope !== "only" && options.showAutomation !== true && isAutomationSessionSummary(session)) return false;
  return true;
}

/** 当前视图下的会话（`archived` 缺省视为未归档；自动化会话默认隐藏；工作台默认隔离 Personal 会话）。 */
export function sessionsForView(sessions: readonly SessionSummary[], view: SessionView, options: SessionViewOptions = {}): SessionSummary[] {
  return sessions.filter((session) => visibleInView(session, view, options));
}

/** 归档计数与列表同口径：隐藏的自动化会话与被隔离的 Personal 会话不计入工作台「已归档 N」。 */
export function archivedSessionCount(sessions: readonly SessionSummary[], options: SessionViewOptions = {}): number {
  let count = 0;
  for (const session of sessions) {
    if (visibleInView(session, "archived", options)) count += 1;
  }
  return count;
}

/**
 * Personal 模式独立会话列表投影：只保留 Personal 会话，按视图与关键词过滤，
 * 置顶优先、同级按最近活动时间降序。
 */
export function personalSessionsForView(
  sessions: readonly SessionSummary[],
  view: SessionView,
  options: { query?: string; mainSessionPath?: string } = {}
): SessionSummary[] {
  const search = options.query?.trim().toLowerCase() ?? "";
  return sessionsForView(sessions, view, { personal: "only", mainSessionPath: options.mainSessionPath })
    .filter((session) => !search || session.title.toLowerCase().includes(search))
    .slice()
    .sort((left, right) => (Number(right.pinned ?? false) - Number(left.pinned ?? false)) || right.modifiedAt - left.modifiedAt);
}

/** Personal 模式独立列表的已归档计数。 */
export function personalArchivedSessionCount(sessions: readonly SessionSummary[], mainSessionPath?: string): number {
  return archivedSessionCount(sessions, { personal: "only", mainSessionPath });
}

/**
 * 多选集合以会话**路径**为键（与主进程命令的入参口径一致：archivedSessionPaths /
 * session.archive 都用路径），不用 id——归档集合本身就是路径集合，两端口径统一。
 */
export type SessionSelection = Record<string, true>;

export function toggleSessionSelection(selected: SessionSelection, path: string): SessionSelection {
  if (!selected[path]) return { ...selected, [path]: true };
  const next = { ...selected };
  delete next[path];
  return next;
}

export function selectSessionPaths(paths: readonly string[]): SessionSelection {
  const next: SessionSelection = {};
  for (const path of paths) next[path] = true;
  return next;
}

/**
 * 选中项里「当前视图内仍然存在」的路径。
 *
 * 选择集是按路径记的，而列表每轮刷新都是新数据：选中项可能被别的入口删掉、
 * 或跑到另一个视图（取消归档后它离开归档屏）。操作前一律以此函数收口，
 * 避免把陈旧路径发进删除 / 归档命令。
 */
export function selectedPathsInView(
  selected: SessionSelection,
  sessions: readonly SessionSummary[],
  view: SessionView,
  options: SessionViewOptions = {}
): string[] {
  return sessionsForView(sessions, view, options)
    .filter((session) => selected[session.path] === true)
    .map((session) => session.path);
}
