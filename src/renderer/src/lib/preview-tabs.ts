/**
 * 预览标签栏的「标准标签操作」纯逻辑（2026-12-14）。
 *
 * 现实痛点：右侧预览一次开十几个标签（文件 / 浏览器 / 终端 / SSH / 工件），
 * 关闭只能一个个点叉。这里把「参考标签 + 操作 → 要关的标签 id」与「批量关闭后
 * 谁接管激活态」两件事收成纯函数，右键菜单、标签条末端的「标签操作」按钮与
 * App 的批量关闭共用同一套口径，也便于单测覆盖边界（首/尾标签、参考标签已消失）。
 */
export type PreviewTabCloseOperation = "self" | "others" | "left" | "right" | "all";

export interface PreviewTabLike {
  id: string;
}

/** 按操作算出需要关闭的标签 id（保持标签栏原有顺序；参考标签不在列表里时只认 all）。 */
export function previewTabCloseIds(ids: readonly string[], referenceId: string, operation: PreviewTabCloseOperation): string[] {
  if (operation === "all") return [...ids];
  const index = ids.indexOf(referenceId);
  if (index < 0) return [];
  switch (operation) {
    case "self":
      return [referenceId];
    case "others":
      return ids.filter((id) => id !== referenceId);
    case "left":
      return ids.slice(0, index);
    default:
      return ids.slice(index + 1);
  }
}

/**
 * 批量关闭后新的激活标签：
 * 1. 原激活标签还活着就保持（关掉别的标签不该把用户从当前内容上踢走）；
 * 2. 否则取被关标签右侧最近的存活标签（与浏览器/VS Code 一致）；
 * 3. 右边没有（关的是最后一个）就取左侧最近的；
 * 4. 全关光返回 undefined，由调用方收起预览状态。
 */
export function nextActivePreviewTabId(tabs: readonly PreviewTabLike[], remainingIds: readonly string[], activeId: string): string | undefined {
  if (remainingIds.length === 0) return undefined;
  if (remainingIds.includes(activeId)) return activeId;
  const activeIndex = tabs.findIndex((tab) => tab.id === activeId);
  if (activeIndex >= 0) {
    for (let index = activeIndex + 1; index < tabs.length; index += 1) {
      const id = tabs[index]!.id;
      if (remainingIds.includes(id)) return id;
    }
    for (let index = activeIndex - 1; index >= 0; index -= 1) {
      const id = tabs[index]!.id;
      if (remainingIds.includes(id)) return id;
    }
  }
  return remainingIds[0];
}

/**
 * 某个参考标签下各批量操作的落刀数量。
 *
 * 菜单用它决定置灰与右侧提示（「关闭右侧 3」这类提示比纯文字更省一次点击试错），
 * `self` 恒定 1（单标签关闭永远可用）。
 */
export function previewTabCloseCounts(ids: readonly string[], referenceId: string): Record<PreviewTabCloseOperation, number> {
  const present = ids.includes(referenceId);
  return {
    self: present ? 1 : 0,
    others: present ? ids.length - 1 : 0,
    left: previewTabCloseIds(ids, referenceId, "left").length,
    right: previewTabCloseIds(ids, referenceId, "right").length,
    all: ids.length
  };
}
