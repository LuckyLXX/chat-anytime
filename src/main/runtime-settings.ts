// Pi 会话 SettingsManager 的组装辅助（utility 进程内共用）。
//
// 背景：Pi 0.86.0 引入 prompt 缓存保温（cacheWarming），缺省 "streaming"——
// 长工具运行期间自发保温请求，消耗真实 token（含 cache_write 计费）。PiDesktop
// 的自动化定时任务无人值守运行，且 PiDesktop 从未提供保温配置 UI——上游缺省
// 的钱不能替用户花。因此这里把应用侧 SettingsManager 一律包一层
// getCacheWarmingMode() => "off"，行为对齐升级前；不写盘（对 Pi 的
// settings.json 零污染），未来若暴露保温 UI，删掉这层包装即可恢复上游缺省。
//
// 注意：SettingsManager 上的方法多、且未来版本可能继续增减，逐方法白名单式
// 包装会在升级时静默丢新方法。因此用 Proxy 只改写 getCacheWarmingMode 这一个
// 读取点，其余成员原样透传（方法绑回原对象）。

import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { resolveEffectiveCompactionSettings, type CompactionSettings } from "../shared/compaction.js";

export interface RuntimeSettingsOverrides {
  /**
   * 动态读取应用层上下文自动压缩配置；未提供或返回 undefined 时完全沿用底层
   * Pi SettingsManager（保留用户手写的 ~/.pi/agent/settings.json / .pi/settings.json）。
   */
  compaction?: () => CompactionSettings | undefined;
}

type CompactionModelLike = { provider: string; id: string; contextWindow?: number };

/**
 * 读侧覆盖包装：
 * 1) 缓存保温一律读作 "off"（不替用户发隐性保温请求，也不写盘污染 Pi settings.json）；
 * 2) 若提供 `overrides.compaction`，按最新应用设置动态计算自动压缩参数（含按窗口占比换算），
 *    保存应用设置后对活跃会话立即生效，无需重建会话。
 * 其余成员原样透传（方法绑回原对象）。
 */
export function withCacheWarmingOff(manager: SettingsManager, overrides?: RuntimeSettingsOverrides): SettingsManager {
  const resolveCompaction = (target: SettingsManager, model?: CompactionModelLike) => {
    const base = target.getCompactionSettings(model as never);
    return resolveEffectiveCompactionSettings(base, overrides?.compaction?.(), model?.contextWindow);
  };
  return new Proxy(manager, {
    get(target, property) {
      if (property === "getCacheWarmingMode") return () => "off" as const;
      if (property === "getCompactionSettings") {
        return (model?: CompactionModelLike) => resolveCompaction(target, model);
      }
      if (property === "getCompactionEnabled") {
        return () => resolveCompaction(target).enabled;
      }
      if (property === "getCompactionReserveTokens") {
        return (model?: CompactionModelLike) => resolveCompaction(target, model).reserveTokens;
      }
      if (property === "getCompactionKeepRecentTokens") {
        return (model?: CompactionModelLike) => resolveCompaction(target, model).keepRecentTokens;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    }
  }) as SettingsManager;
}
