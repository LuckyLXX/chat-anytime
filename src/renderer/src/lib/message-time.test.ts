import { describe, expect, it } from "vitest";
import {
  formatDateDividerLabel,
  formatFullDateTime,
  formatMessageClock,
  formatRelativeDateTime,
  formatSessionListTime,
  shouldShowDateDivider
} from "./message-time";

describe("message-time formatting helpers", () => {
  const now = new Date(2026, 11, 24, 16, 30, 0).getTime(); // 2026-12-24 16:30:00 (Thu)
  const todayMorning = new Date(2026, 11, 24, 9, 5, 12).getTime();
  const yesterdayEvening = new Date(2026, 11, 23, 18, 42, 8).getTime();
  const earlierThisYear = new Date(2026, 11, 20, 8, 15, 0).getTime();
  const lastYear = new Date(2025, 4, 3, 21, 7, 30).getTime();

  it("formats HH:mm clock and full YYYY-MM-DD HH:mm:ss tooltip safely", () => {
    expect(formatMessageClock(todayMorning)).toBe("09:05");
    expect(formatFullDateTime(todayMorning)).toBe("2026-12-24 09:05:12");
    expect(formatMessageClock(undefined)).toBe("");
    expect(formatMessageClock(0)).toBe("");
    expect(formatFullDateTime(Number.NaN)).toBe("");
  });

  it("decides cross-day dividers: omits on today-only start, shows on historical start or day change", () => {
    // 今天开启的会话首条与同日后续不插分隔线
    expect(shouldShowDateDivider(undefined, todayMorning, now)).toBe(false);
    expect(shouldShowDateDivider(todayMorning, now, now)).toBe(false);
    // 历史日期开头的会话插首条日期分隔线
    expect(shouldShowDateDivider(undefined, yesterdayEvening, now)).toBe(true);
    // 跨天切换时插分隔线
    expect(shouldShowDateDivider(yesterdayEvening, todayMorning, now)).toBe(true);
    // 无效时间戳安全返回 false
    expect(shouldShowDateDivider(todayMorning, 0, now)).toBe(false);
  });

  it("formats date divider labels for today, yesterday, same year, and cross year", () => {
    expect(formatDateDividerLabel(todayMorning, now)).toBe("今天 · 12月24日 周四");
    expect(formatDateDividerLabel(yesterdayEvening, now)).toBe("昨天 · 12月23日 周三");
    expect(formatDateDividerLabel(earlierThisYear, now)).toBe("12月20日 周日");
    expect(formatDateDividerLabel(lastYear, now)).toBe("2025年5月3日 周六");
  });

  it("formats compact relative date-time and session list time", () => {
    expect(formatRelativeDateTime(todayMorning, now)).toBe("今天 09:05");
    expect(formatRelativeDateTime(yesterdayEvening, now)).toBe("昨天 18:42");
    expect(formatRelativeDateTime(earlierThisYear, now)).toBe("12/20 08:15");
    expect(formatRelativeDateTime(lastYear, now)).toBe("2025/5/3 21:07");

    expect(formatSessionListTime(todayMorning, now)).toBe("今天 09:05");
    expect(formatSessionListTime(yesterdayEvening, now)).toBe("昨天 18:42");
    expect(formatSessionListTime(earlierThisYear, now)).toBe("12月20日");
    expect(formatSessionListTime(lastYear, now)).toBe("2025年5月3日");
  });
});
