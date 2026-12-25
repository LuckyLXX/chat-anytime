import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { THEME_CONTRACT } from "../shared/theme-contract.js";

/**
 * 主题契约统一同步守卫（替代 AGENTS.md §10 近 10 KB 的手工五处镜像文本）。
 *
 * 强制校验四件事：
 *  1. `THEME_CONTRACT`（src/shared/theme-contract.ts）自身无重复条目、公开与退役不交叠；
 *  2. `resources/skills/pidesktop-theme-creator/scripts/check_theme.py` 的全部集合与
 *     `THEME_CONTRACT` 双向精确相等；
 *  3. 渲染端 `src/renderer/src/**` 的静态 `data-pane` / `data-composer-zone` /
 *     `data-part` / `data-surface` / `data-control` 均已在契约或 `internalNonContract` 登记；
 *  4. 随包主题创建技能（SKILL.md / references/variables.md）与 `docs/theme-guide.md`
 *     （若存在）中的公开钩子与计数与 `THEME_CONTRACT` 一致，且无退役钩子泄露进公开区。
 */
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const read = (rel: string): string => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n?/gu, "\n");

function walkFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, acc);
    else if (/\.(?:ts|tsx)$/u.test(entry.name) && !entry.name.includes(".test.")) acc.push(full);
  }
  return acc;
}

function checkerSet(source: string, name: string): Set<string> {
  const match = new RegExp(`${name}\\s*=\\s*frozenset\\(\\{([\\s\\S]*?)\\}\\)`, "u").exec(source);
  if (!match) throw new Error(`check_theme.py 缺少 ${name}`);
  return new Set([...match[1]!.matchAll(/"([a-z0-9-]+)"/gu)].map((item) => item[1]!));
}

function retiredSet(source: string, kind: string): Set<string> {
  const block = source.slice(source.indexOf("RETIRED_HOOK_VALUES = {"));
  const match = new RegExp(`"${kind}":\\s*frozenset\\(\\{([\\s\\S]*?)\\}\\)`, "u").exec(block);
  if (!match) throw new Error(`check_theme.py 缺少 RETIRED_HOOK_VALUES.${kind}`);
  return new Set([...match[1]!.matchAll(/"([a-z0-9-]+)"/gu)].map((item) => item[1]!));
}

function valueUiStatesFromChecker(source: string): Record<string, string[]> {
  const start = source.indexOf("VALUE_UI_STATES = {");
  const end = source.indexOf("\n}", start);
  const block = source.slice(start, end);
  const out: Record<string, string[]> = {};
  for (const match of block.matchAll(/"(data-ui-[a-z-]+)":\s*frozenset\(\{([^}]*)\}\)/gu)) {
    out[match[1]!] = [...match[2]!.matchAll(/"([a-z0-9-]+)"/gu)].map((item) => item[1]!).sort();
  }
  return out;
}

function containsToken(body: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, "u").test(body);
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

const checkerSource = read("resources/skills/pidesktop-theme-creator/scripts/check_theme.py");
const skillSource = read("resources/skills/pidesktop-theme-creator/SKILL.md");
const variablesSource = read("resources/skills/pidesktop-theme-creator/references/variables.md");

describe("THEME_CONTRACT 自洽性", () => {
  it("所有公开/退役列表内部无重复，且公开与退役无交集", () => {
    for (const [label, list] of [
      ["panes", THEME_CONTRACT.panes],
      ["controls", THEME_CONTRACT.controls],
      ["roles", THEME_CONTRACT.roles],
      ["parts", THEME_CONTRACT.parts],
      ["surfaces", THEME_CONTRACT.surfaces],
      ["composerZones", THEME_CONTRACT.composerZones],
      ["previewZones", THEME_CONTRACT.previewZones],
      ["previewKinds", THEME_CONTRACT.previewKinds],
      ["cardKinds", THEME_CONTRACT.cardKinds],
      ["cardStates", THEME_CONTRACT.cardStates],
      ["booleanUiStates", THEME_CONTRACT.booleanUiStates]
    ] as const) {
      expect(new Set(list).size, `${label} 含重复条目`).toBe(list.length);
    }

    const retiredPanes = new Set<string>(THEME_CONTRACT.retired.pane);
    const retiredControls = new Set<string>(THEME_CONTRACT.retired.control);
    expect(THEME_CONTRACT.panes.filter((p) => retiredPanes.has(p))).toEqual([]);
    expect(THEME_CONTRACT.controls.filter((c) => retiredControls.has(c))).toEqual([]);
  });
});

describe("THEME_CONTRACT ↔ check_theme.py 双向精确一致", () => {
  it("全部 KNOWN_* 集合逐项相等（零漂移）", () => {
    expect(sorted(checkerSet(checkerSource, "KNOWN_PANES"))).toEqual(sorted(THEME_CONTRACT.panes));
    expect(sorted(checkerSet(checkerSource, "KNOWN_CONTROLS"))).toEqual(sorted(THEME_CONTRACT.controls));
    expect(sorted(checkerSet(checkerSource, "KNOWN_ROLES"))).toEqual(sorted(THEME_CONTRACT.roles));
    expect(sorted(checkerSet(checkerSource, "KNOWN_PARTS"))).toEqual(sorted(THEME_CONTRACT.parts));
    expect(sorted(checkerSet(checkerSource, "KNOWN_SURFACES"))).toEqual(sorted(THEME_CONTRACT.surfaces));
    expect(sorted(checkerSet(checkerSource, "KNOWN_ROW_KINDS"))).toEqual(sorted(THEME_CONTRACT.rowKinds));
    expect(sorted(checkerSet(checkerSource, "KNOWN_NODE_KINDS"))).toEqual(sorted(THEME_CONTRACT.nodeKinds));
    expect(sorted(checkerSet(checkerSource, "KNOWN_NODE_STATES"))).toEqual(sorted(THEME_CONTRACT.nodeStates));
    expect(sorted(checkerSet(checkerSource, "KNOWN_COMPOSER_ZONES"))).toEqual(sorted(THEME_CONTRACT.composerZones));
    expect(sorted(checkerSet(checkerSource, "KNOWN_PREVIEW_ZONES"))).toEqual(sorted(THEME_CONTRACT.previewZones));
    expect(sorted(checkerSet(checkerSource, "KNOWN_PREVIEW_KINDS"))).toEqual(sorted(THEME_CONTRACT.previewKinds));
    expect(sorted(checkerSet(checkerSource, "KNOWN_CARD_KINDS"))).toEqual(sorted(THEME_CONTRACT.cardKinds));
    expect(sorted(checkerSet(checkerSource, "KNOWN_CARD_STATES"))).toEqual(sorted(THEME_CONTRACT.cardStates));
    expect(sorted(checkerSet(checkerSource, "KNOWN_LAYER_KINDS"))).toEqual(sorted(THEME_CONTRACT.layerKinds));
    expect(sorted(checkerSet(checkerSource, "KNOWN_UI_STATES"))).toEqual(sorted(THEME_CONTRACT.booleanUiStates));
  });

  it("VALUE_UI_STATES 与 RETIRED_* 集合逐项相等", () => {
    const expectedValueStates = Object.fromEntries(
      Object.entries(THEME_CONTRACT.valueUiStates).map(([k, v]) => [k, sorted(v)])
    );
    expect(valueUiStatesFromChecker(checkerSource)).toEqual(expectedValueStates);
    expect(sorted(retiredSet(checkerSource, "pane"))).toEqual(sorted(THEME_CONTRACT.retired.pane));
    expect(sorted(retiredSet(checkerSource, "control"))).toEqual(sorted(THEME_CONTRACT.retired.control));
    expect(sorted(retiredSet(checkerSource, "composer-zone"))).toEqual(sorted(THEME_CONTRACT.retired.composerZone));
    expect(sorted(checkerSet(checkerSource, "RETIRED_UI_STATES"))).toEqual(sorted(THEME_CONTRACT.retired.uiStates));
  });
});

describe("THEME_CONTRACT ↔ 渲染器源码覆盖校验", () => {
  const rendererFiles = walkFiles(join(repoRoot, "src/renderer/src"));
  const extractAttr = (attr: string): Set<string> => {
    const found = new Set<string>();
    const re = new RegExp(`data-${attr}="([a-z0-9-]+)"`, "gu");
    for (const file of rendererFiles) {
      const txt = readFileSync(file, "utf8");
      for (const m of txt.matchAll(re)) found.add(m[1]!);
    }
    return found;
  };

  it("渲染器中每一个静态 data-pane 都在契约或 internalNonContract 中登记，且公开 pane 真实存在", () => {
    const renderedPanes = extractAttr("pane");
    const allowed = new Set<string>([...THEME_CONTRACT.panes, ...THEME_CONTRACT.internalNonContract.panes]);
    const unregistered = sorted([...renderedPanes].filter((p) => !allowed.has(p)));
    expect(unregistered, `发现未分类的 data-pane（请加入 THEME_CONTRACT.panes 或 internalNonContract.panes）：${unregistered.join(", ")}`).toEqual([]);

    const missingInRenderer = sorted(THEME_CONTRACT.panes.filter((p) => !renderedPanes.has(p)));
    expect(missingInRenderer, `公开契约里的 data-pane 在渲染器源码中未找到：${missingInRenderer.join(", ")}`).toEqual([]);
  });

  it("渲染器中每一个静态 data-control 都在契约或 internalNonContract 中登记", () => {
    const renderedControls = extractAttr("control");
    const allowed = new Set<string>([...THEME_CONTRACT.controls, ...THEME_CONTRACT.internalNonContract.controls]);
    const unregistered = sorted([...renderedControls].filter((c) => !allowed.has(c)));
    expect(unregistered, `发现未分类的 data-control（请加入 THEME_CONTRACT.controls 或 internalNonContract.controls）：${unregistered.join(", ")}`).toEqual([]);
  });

  it("data-composer-zone / data-preview-zone / data-card-kind / data-part / data-surface 与渲染器源码双向一致", () => {
    expect(sorted(extractAttr("composer-zone"))).toEqual(sorted(THEME_CONTRACT.composerZones));
    expect(sorted(extractAttr("preview-zone"))).toEqual(sorted(THEME_CONTRACT.previewZones));
    expect(sorted(extractAttr("card-kind"))).toEqual(sorted(THEME_CONTRACT.cardKinds));
    expect(sorted(extractAttr("part"))).toEqual(sorted(THEME_CONTRACT.parts));
    expect(sorted(extractAttr("surface"))).toEqual(sorted(THEME_CONTRACT.surfaces));
  });
});

describe("THEME_CONTRACT ↔ 随包主题创建技能与用户指南同步", () => {
  it("pidesktop-theme-creator 的 SKILL.md 与 references/variables.md 计数与钩子清单一致", () => {
    expect(skillSource).toContain(`主要区域（${THEME_CONTRACT.panes.length}）`);
    expect(skillSource).toContain(`关键控件（${THEME_CONTRACT.controls.length}）`);
    expect(variablesSource).toContain(`\`data-pane\`（${THEME_CONTRACT.panes.length}）`);
    expect(variablesSource).toContain(`\`data-control\`（${THEME_CONTRACT.controls.length}）`);

    for (const [label, body] of [["SKILL.md", skillSource], ["variables.md", variablesSource]] as const) {
      const missingPanes = THEME_CONTRACT.panes.filter((p) => !containsToken(body, p));
      const missingControls = THEME_CONTRACT.controls.filter((c) => !containsToken(body, c));
      expect(missingPanes, `${label} 缺少 data-pane：${missingPanes.join(", ")}`).toEqual([]);
      expect(missingControls, `${label} 缺少 data-control：${missingControls.join(", ")}`).toEqual([]);
    }
  });

  it("若仓库保留了 docs/theme-guide.md，则其中包含所有公开 data-pane 且公开段无已退役 workflow-* 钩子", () => {
    const guideRel = "docs/theme-guide.md";
    if (!existsSync(join(repoRoot, guideRel))) return;
    const guide = read(guideRel);
    const missingPanes = THEME_CONTRACT.panes.filter((p) => !containsToken(guide, p));
    expect(missingPanes, `docs/theme-guide.md 缺少 data-pane：${missingPanes.join(", ")}`).toEqual([]);
    const guidePublic = guide.split("**工作流编排退役（2026-11-23 迁移说明）**")[0]!;
    expect(/\[data-(?:pane|control|composer-zone)="workflow-[a-z-]+"\]|`workflow-[a-z-]+`/u.test(guidePublic)).toBe(false);
  });
});
