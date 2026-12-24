/**
 * 对话消息、轮次导航、检索结果与会话列表共用的轻量时间格式化工具（本地时区）。
 *
 * 设计口径：
 * - 单条消息旁默认只给紧凑 `HH:mm`（悬停 tooltip 给完整 `YYYY-MM-DD HH:mm:ss`），
 *   避免每条气泡都重复「几月几号」造成视觉噪音；
 * - 跨天或历史会话通过 `shouldShowDateDivider` 在日期变化处插入居中分隔条；
 * - 所有函数对无效/缺失时间戳安全兜底返回 `""` / `false`。
 */

const DAY_MS = 86_400_000;
const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function isValidTimestamp(ts?: number): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0;
}

function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本地日历日键（YYYY-MM-DD），用于 O(1) 判定相邻消息是否跨天。 */
export function localDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** `HH:mm`（如 `16:18`），无效时间戳返回空串。 */
export function formatMessageClock(ts?: number): string {
  if (!isValidTimestamp(ts)) return "";
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 完整本地时间 `YYYY-MM-DD HH:mm:ss`，用于 tooltip 与无障碍说明。 */
export function formatFullDateTime(ts?: number): string {
  if (!isValidTimestamp(ts)) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * 时间线跨天日期分隔条文案：
 * - 今天：`今天 · 12月24日 周四`
 * - 昨天：`昨天 · 12月23日 周三`
 * - 同年：`12月22日 周二`
 * - 跨年：`2025年12月22日 周一`
 */
export function formatDateDividerLabel(ts: number, now = Date.now()): string {
  if (!isValidTimestamp(ts)) return "";
  const d = new Date(ts);
  const nowDate = new Date(now);
  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / DAY_MS);
  const md = `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY_CN[d.getDay()]}`;
  if (diffDays === 0) return `今天 · ${md}`;
  if (diffDays === 1) return `昨天 · ${md}`;
  if (d.getFullYear() === nowDate.getFullYear()) return md;
  return `${d.getFullYear()}年${md}`;
}

/**
 * 判断当前消息前是否需要插一条日期分隔条：
 * - 首条消息：仅当不是「今天」时才展示日期（今天开启的会话保持零噪音）；
 * - 后续消息：仅当与前一条消息不在同一本地自然日时插入。
 */
export function shouldShowDateDivider(prevTs: number | undefined, currTs: number | undefined, now = Date.now()): boolean {
  if (!isValidTimestamp(currTs)) return false;
  if (!isValidTimestamp(prevTs)) {
    return localDayKey(currTs) !== localDayKey(now);
  }
  return localDayKey(prevTs) !== localDayKey(currTs);
}

/**
 * 周边内容（轮次浮窗 / 搜索命中 / 任务流卡片）的紧凑相对日期时间：
 * - 今天：`今天 16:18`
 * - 昨天：`昨天 18:44`
 * - 同年：`12/22 09:15`
 * - 跨年：`2025/12/22 09:15`
 */
export function formatRelativeDateTime(ts?: number, now = Date.now()): string {
  if (!isValidTimestamp(ts)) return "";
  const d = new Date(ts);
  const nowDate = new Date(now);
  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / DAY_MS);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diffDays === 0) return `今天 ${clock}`;
  if (diffDays === 1) return `昨天 ${clock}`;
  if (d.getFullYear() === nowDate.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()} ${clock}`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${clock}`;
}

/**
 * 侧栏会话列表副标题时间：今天/昨天带具体时刻，更早保持简洁月日（跨年带年）。
 */
export function formatSessionListTime(ts?: number, now = Date.now()): string {
  if (!isValidTimestamp(ts)) return "";
  const d = new Date(ts);
  const nowDate = new Date(now);
  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / DAY_MS);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diffDays === 0) return `今天 ${clock}`;
  if (diffDays === 1) return `昨天 ${clock}`;
  if (d.getFullYear() === nowDate.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
