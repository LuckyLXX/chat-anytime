import { describe, expect, it } from "vitest";
import {
  addPane,
  balancedAddPane,
  clampRatio,
  containsLeaf,
  countLeaves,
  firstLeafId,
  leafIds,
  parseStoredSplitLayout,
  pruneToIds,
  removePane,
  replaceLeaf,
  swapRootChildren,
  toggleRootDirection,
  updateRatio,
  type SplitNode
} from "./split-layout";

const leaf = (sessionId: string): SplitNode => ({ kind: "leaf", sessionId });

describe("addPane", () => {
  it("无树时以焦点会话 + 新会话建根分割", () => {
    const tree = addPane(null, "a", "b", "row");
    expect(tree).toEqual({ kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] });
  });

  it("对焦点叶递归再分割（新会话在右侧/下方 = 第二子树）", () => {
    let tree = addPane(null, "a", "b", "row");
    tree = addPane(tree, "a", "c", "column");
    expect(tree).toEqual({
      kind: "split",
      direction: "row",
      ratio: 0.5,
      children: [
        { kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("c")] },
        leaf("b")
      ]
    });
    expect(leafIds(tree)).toEqual(["a", "c", "b"]);
  });

  it("焦点会话不在树中时回退到首个叶子", () => {
    const tree = addPane(leaf("a"), "zzz", "b", "row");
    expect(leafIds(tree)).toEqual(["a", "b"]);
  });
});

describe("balancedAddPane", () => {
  it("无树时首次分屏默认左右、anchor 在第一格", () => {
    expect(balancedAddPane(null, "a", "b")).toEqual({ kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] });
    expect(balancedAddPane(null, "a", "a")).toEqual(leaf("a"));
    expect(balancedAddPane(null, undefined, "b")).toEqual(leaf("b"));
  });

  it("2 分后加第 3 格：平局取最右叶子、方向 column → 右半上下（图示②）", () => {
    const tree = addPane(null, "a", "b", "row"); // row[a,b]
    // a / b 面积相同（各一个 row split），平局取最右 b；b 高瘦（row 1 > col 0）→ column → row[a|column[b,c]]
    expect(balancedAddPane(tree, "a", "c")).toEqual({
      kind: "split", direction: "row", ratio: 0.5,
      children: [
        leaf("a"),
        { kind: "split", direction: "column", ratio: 0.5, children: [leaf("b"), leaf("c")] }
      ]
    });
  });

  it("3 分后加第 4 格：选面积最大的左侧 a 拆成 column → 田字格（顺时针，图示③）", () => {
    let tree = addPane(null, "a", "b", "row");
    tree = balancedAddPane(tree, "a", "c"); // row[a | column[b,c]]
    // 叶子 a(sum1)、b(sum2)、c(sum2)：a 面积最大，a 高瘦（row 1 > col 0）→ column
    expect(balancedAddPane(tree, "a", "d")).toEqual({
      kind: "split", direction: "row", ratio: 0.5,
      children: [
        { kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("d")] },
        { kind: "split", direction: "column", ratio: 0.5, children: [leaf("b"), leaf("c")] }
      ]
    });
  });

  it("4 格后不再通过 balancedAddPane 扩张（由调用方按 MAX_SPLIT_PANES 拦截）", () => {
    let tree = addPane(null, "a", "b", "row");
    tree = balancedAddPane(tree, "a", "c");
    tree = balancedAddPane(tree, "a", "d");
    // 4 格已是田字格；若再插，会从某个叶继续拆（算法不主动限制上限，上限由调用侧守护）。
    const next = balancedAddPane(tree, "a", "e");
    expect(countLeaves(next)).toBe(5);
  });
});

describe("removePane", () => {
  it("剪叶后单子塌缩", () => {
    let tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [{ kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("c")] }, leaf("b")] };
    expect(removePane(tree, "c")).toEqual({ kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] });
  });
  it("剪叶后单子塌缩", () => {
    let tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [{ kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("c")] }, leaf("b")] };
    expect(removePane(tree, "c")).toEqual({ kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] });
  });

  it("剪到只剩一个叶子时返回该叶子（退出分屏由调用方判定）", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] };
    expect(removePane(tree, "b")).toEqual(leaf("a"));
    expect(removePane(leaf("a"), "a")).toBeNull();
  });

  it("目标不在树中返回原树", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] };
    expect(removePane(tree, "zzz")).toEqual(tree);
  });
});

describe("replaceLeaf / updateRatio / pruneToIds", () => {
  it("replaceLeaf 只替换目标叶子", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] };
    expect(replaceLeaf(tree, "b", leaf("new"))).toEqual({ kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("new")] });
  });

  it("updateRatio 按路径定位目标节点并夹取范围（路径末位即目标自身，空路径 = 根）", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [{ kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("c")] }, leaf("b")] };
    // 空路径 = 根节点（两格分屏拖根分隔条）。
    expect(updateRatio(tree, [], 0.7)).toEqual({ ...tree, ratio: 0.7 });
    // [0] = 根的 children[0]（内层 column）。
    expect(updateRatio(tree, [0], 0.05)).toEqual({ ...tree, children: [{ ...tree.children[0], ratio: clampRatio(0.05) }, tree.children[1]] });
    // 越界步长返回原树。
    expect(updateRatio(tree, [9], 0.7)).toBe(tree);
    expect(updateRatio(tree, [0, 0], 0.3)).toBe(tree); // 叶子下无 split，原样返回
  });

  it("updateRatio 回归：三分屏 row(A, column(B,C)) 拖横分隔条只改 column，不动根", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), { kind: "split", direction: "column", ratio: 0.5, children: [leaf("b"), leaf("c")] }] };
    const next = updateRatio(tree, [1], 0.8) as Extract<SplitNode, { kind: "split" }>;
    expect(next.ratio).toBe(0.5); // 根（左右）比例不动
    expect(next.children[1]).toEqual({ kind: "split", direction: "column", ratio: 0.8, children: [leaf("b"), leaf("c")] });
    expect(next.children[0]).toBe((tree as Extract<SplitNode, { kind: "split" }>).children[0]); // 未受影响子树保持原引用（memo 前提）
  });

  it("pruneToIds 移除全部失效叶子并在仅剩一格时退出", () => {
    let tree: SplitNode = { kind: "split", direction: "row", ratio: 0.5, children: [{ kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("c")] }, leaf("b")] };
    expect(pruneToIds(tree, new Set(["a", "b", "c"]))).toEqual({ tree, removed: [] });
    expect(pruneToIds(tree, new Set(["a", "b"]))).toEqual({ tree: { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] }, removed: ["c"] });
    expect(pruneToIds(tree, new Set(["a"]))).toEqual({ tree: null, removed: ["c", "b"] });
    expect(pruneToIds(tree, new Set())).toEqual({ tree: null, removed: ["a", "c", "b"] });
  });
});

describe("parseStoredSplitLayout", () => {
  it("合法布局往返解析", () => {
    const tree = addPane(addPane(null, "a", "b", "row"), "a", "c", "column");
    const stored = JSON.stringify({ tree, focusedPane: "c" });
    expect(parseStoredSplitLayout(stored)).toEqual({ tree, focusedPane: "c" });
  });

  it("损坏 JSON / 非法结构 / 超上限 / 重复会话全部丢弃", () => {
    expect(parseStoredSplitLayout(null)).toBeUndefined();
    expect(parseStoredSplitLayout("not json")).toBeUndefined();
    expect(parseStoredSplitLayout('{"tree":{"kind":"weird"}}')).toBeUndefined();
    expect(parseStoredSplitLayout('{"tree":{"kind":"leaf","sessionId":"a"}}')).toEqual({ tree: leaf("a"), focusedPane: "a" });
    const five: SplitNode = {
      kind: "split", direction: "row", ratio: 0.5,
      children: [
        { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("b")] },
        { kind: "split", direction: "row", ratio: 0.5, children: [leaf("c"), leaf("d")] }
      ]
    };
    expect(countLeaves(five)).toBe(4);
    expect(parseStoredSplitLayout(JSON.stringify({ tree: addPane(five, "a", "e", "row") }))).toBeUndefined();
    expect(parseStoredSplitLayout(JSON.stringify({ tree: { kind: "split", direction: "row", ratio: 0.5, children: [leaf("a"), leaf("a")] } }))).toBeUndefined();
  });

  it("focusedPane 缺省取首个叶子", () => {
    expect(parseStoredSplitLayout(JSON.stringify({ tree: { kind: "split", direction: "row", ratio: 0.5, children: [leaf("x"), leaf("y")] } }))).toEqual({ tree: { kind: "split", direction: "row", ratio: 0.5, children: [leaf("x"), leaf("y")] }, focusedPane: "x" });
  });
});

describe("firstLeafId", () => {
  it("深度优先取最左上叶子", () => {
    const tree = addPane(addPane(null, "a", "b", "row"), "a", "c", "column");
    expect(firstLeafId(tree)).toBe("a");
  });
});

describe("containsLeaf / toggleRootDirection / swapRootChildren", () => {
  it("containsLeaf 递归定位目标会话", () => {
    const tree = addPane(addPane(null, "a", "b", "row"), "a", "c", "column");
    expect(containsLeaf(tree, "c")).toBe(true);
    expect(containsLeaf(tree, "b")).toBe(true);
    expect(containsLeaf(tree, "missing")).toBe(false);
  });

  it("toggleRootDirection 仅翻转根节点方向，叶子原样返回", () => {
    const tree = addPane(null, "a", "b", "row");
    expect(toggleRootDirection(tree)).toEqual({ kind: "split", direction: "column", ratio: 0.5, children: [leaf("a"), leaf("b")] });
    const single = leaf("a");
    expect(toggleRootDirection(single)).toBe(single);
  });

  it("swapRootChildren 互换两侧子树并对称翻转 ratio", () => {
    const tree: SplitNode = { kind: "split", direction: "row", ratio: 0.3, children: [leaf("a"), leaf("b")] };
    expect(swapRootChildren(tree)).toEqual({ kind: "split", direction: "row", ratio: 0.7, children: [leaf("b"), leaf("a")] });
    const single = leaf("a");
    expect(swapRootChildren(single)).toBe(single);
  });
});
