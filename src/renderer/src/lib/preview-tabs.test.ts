import { describe, expect, it } from "vitest";
import { nextActivePreviewTabId, previewTabCloseCounts, previewTabCloseIds } from "./preview-tabs";

const ids = ["a", "b", "c", "d"] as const;

describe("预览标签批量关闭：选择范围", () => {
  it("关闭自己只命中参考标签", () => {
    expect(previewTabCloseIds(ids, "c", "self")).toEqual(["c"]);
  });

  it("关闭其他命中除参考标签外的全部（保留原有顺序）", () => {
    expect(previewTabCloseIds(ids, "c", "others")).toEqual(["a", "b", "d"]);
  });

  it("关闭左侧只命中参考标签之前的部分", () => {
    expect(previewTabCloseIds(ids, "c", "left")).toEqual(["a", "b"]);
    expect(previewTabCloseIds(ids, "a", "left")).toEqual([]);
  });

  it("关闭右侧只命中参考标签之后的部分", () => {
    expect(previewTabCloseIds(ids, "c", "right")).toEqual(["d"]);
    expect(previewTabCloseIds(ids, "d", "right")).toEqual([]);
  });

  it("全部关闭命中全部（含参考标签）", () => {
    expect(previewTabCloseIds(ids, "b", "all")).toEqual(["a", "b", "c", "d"]);
  });

  it("参考标签已不在列表里（竞态）时除全部关闭外都不误伤", () => {
    expect(previewTabCloseIds(ids, "gone", "self")).toEqual([]);
    expect(previewTabCloseIds(ids, "gone", "others")).toEqual([]);
    expect(previewTabCloseIds(ids, "gone", "left")).toEqual([]);
    expect(previewTabCloseIds(ids, "gone", "right")).toEqual([]);
    expect(previewTabCloseIds(ids, "gone", "all")).toEqual(["a", "b", "c", "d"]);
  });

  it("数量口径与落刀列表一致（菜单置灰与提示用）", () => {
    expect(previewTabCloseCounts(ids, "b")).toEqual({ self: 1, others: 3, left: 1, right: 2, all: 4 });
    expect(previewTabCloseCounts(["only"], "only")).toEqual({ self: 1, others: 0, left: 0, right: 0, all: 1 });
    expect(previewTabCloseCounts(ids, "gone")).toEqual({ self: 0, others: 0, left: 0, right: 0, all: 4 });
  });
});

describe("预览标签批量关闭：激活标签接管", () => {
  const tabs = ids.map((id) => ({ id }));

  it("当前激活标签没被关掉就保持", () => {
    expect(nextActivePreviewTabId(tabs, ["b", "d"], "b")).toBe("b");
  });

  it("当前标签被关掉时切到右侧最近的存活标签", () => {
    expect(nextActivePreviewTabId(tabs, ["a", "d"], "b")).toBe("d");
  });

  it("右侧全被关掉时回落左侧最近", () => {
    expect(nextActivePreviewTabId(tabs, ["a", "c"], "d")).toBe("c");
    expect(nextActivePreviewTabId(tabs, ["b"], "a")).toBe("b");
  });

  it("全关光返回 undefined", () => {
    expect(nextActivePreviewTabId(tabs, [], "a")).toBeUndefined();
  });

  it("激活 id 已陈旧（不在当前列表）时取第一个存活标签", () => {
    expect(nextActivePreviewTabId(tabs, ["c", "d"], "gone")).toBe("c");
  });
});
