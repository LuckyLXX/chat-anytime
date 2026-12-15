import { useCallback, useEffect, useRef, useState } from "react";

/** 「已保存」提示的停留时长：与通用页 Jev 保存提示同一节拍（2.5s）。 */
export const SAVED_HINT_MS = 2500;

/**
 * 设置页保存后的「已保存」瞬时提示（2026-12-15）。
 *
 * 背景：设置弹窗的保存不再自动关闭（用户要求只手动点 X 关闭），保存成功后
 * 必须原地给一句确认，否则点完按钮界面毫无变化，像没生效。
 *
 * 语义：markSaved() 亮起并重新计时；到点自动熄灭；用户继续编辑时调 clear()
 * 立刻熄灭（避免「明明又改了却还写着已保存」）；卸载时清掉未触发的定时器。
 */
export function useSavedHint(ms: number = SAVED_HINT_MS): { saved: boolean; markSaved(): void; clearSaved(): void } {
  const [saved, setSaved] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const clearTimer = useCallback((): void => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);
  const markSaved = useCallback((): void => {
    clearTimer();
    setSaved(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setSaved(false);
    }, ms);
  }, [clearTimer, ms]);
  const clearSaved = useCallback((): void => {
    clearTimer();
    setSaved(false);
  }, [clearTimer]);
  useEffect(() => clearTimer, [clearTimer]);
  return { saved, markSaved, clearSaved };
}
