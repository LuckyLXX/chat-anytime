import {
  MEMORY_DEDUPE_SIMILARITY_THRESHOLD,
  MEMORY_PINNED_MAX_PER_LIBRARY,
  MEMORY_SNAPSHOT_BUDGET_CHARS,
  MEMORY_UNUSED_STALE_DAYS,
  type MemoryEntry,
  type MemoryKind
} from "./memory.js";

/**
 * 记忆库健康检查 v5（纯函数，无直接 IO）。
 *
 * 只关注真正有行动价值的五类信号：
 * 1. missing-anchor：记忆锚定的代码路径在工作区已不存在（最精准的过时信号）；
 * 2. code-detail-suspect：疑似代码实现细节/文件清单/改动流水（可直接读源码推得，不应进长期记忆）；
 * 3. unused：创建超过 60 天且 0 命中的非置顶条目（可能是噪音）；
 * 4. duplicate：同库活跃条目之间标题/关键词高度重叠；
 * 5. index-pressure / pinned-pressure：冻结索引或常驻置顶接近上限。
 */
export type MemoryHealthIssueKind =
  | "index-pressure"
  | "pinned-pressure"
  | "missing-anchor"
  | "code-detail-suspect"
  | "unused"
  | "duplicate";

export interface MemoryHealthIssue {
  kind: MemoryHealthIssueKind;
  severity: "warn" | "info";
  entryId?: string;
  title?: string;
  message: string;
  suggestion: string;
}

export interface MemoryDuplicateGroup {
  ids: string[];
  titles: string[];
  score: number;
}

export interface MemoryHealth {
  total: number;
  active: number;
  pinned: number;
  archived: number;
  superseded: number;
  chars: number;
  byKind: Record<MemoryKind, number>;
  indexChars: number;
  indexBudget: number;
  issues: MemoryHealthIssue[];
  duplicates: MemoryDuplicateGroup[];
  checkedAt: number;
}

export interface MemoryHealthInput {
  indexChars: number;
  indexBudget?: number;
  now?: number;
  /** 可选：检验某条记忆锚定的工作区相对路径是否仍存在（项目库注入 fs.existsSync）。 */
  anchorExists?: (anchor: string) => boolean;
}

export function tokenizeMemorySimilarity(text: string): Set<string> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens = new Set<string>();
  for (const match of normalized.matchAll(/[a-z0-9_]+|[\u3400-\u9fff]+/gu)) {
    const run = match[0]!;
    if (/^[a-z0-9_]+$/u.test(run)) {
      tokens.add(run);
      continue;
    }
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return tokens;
}

/** Sørensen-Dice 相似度（对中文 bigram 词序微调比 Jaccard 更平滑）。 */
export function tokenSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  return (2 * intersection) / (left.size + right.size);
}

const CODE_FILE_PATH_RE = /\b(?:src|lib|app|packages|resources|scripts|test|tests|components|pages|server|client)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|css|scss|vue|svelte|json|sql|sh)\b/gu;
const CODE_INVENTORY_PHRASE_RE = /(?:文件清单|目录结构|模块结构|代码结构|改动流水|修改了以下文件|新增了以下文件|涉及以下文件|实现细节|包含以下(?:方法|函数|字段|接口|文件|组件)|类结构|函数签名|导出(?:了|以下)(?:函数|方法|类|常量)|文件位于|行号\s*\d+|第\s*\d+\s*[-–~]\s*\d+\s*行)/u;
const TRANSIENT_CHANGELOG_RE = /(?:本次改动|本轮已完成|已修复完毕|刚刚修改了|临时进度|待合并|已完成以下改造)/u;
const IMPLEMENTATION_WALKTHROUGH_RE = /(?:调用了|接收参数|返回对象|内部通过|透传给|封装了|定义在|注册在)/u;

/**
 * 启发式识别「疑似代码实现细节 / 文件清单 / 改动流水」噪音条目（纯函数，无 IO）。
 *
 * 原则：代码与 git 是最终事实源；用户偏好（preference）、不可试错流程（workflow）、
 * 以及写明了被否决方案（rejected）的架构决策不受此启发式误伤。
 */
export function detectCodeDetailSuspect(entry: MemoryEntry): string | undefined {
  if (entry.kind === "preference" || entry.kind === "workflow") return undefined;
  if (entry.kind === "decision" && Boolean(entry.rejected?.trim())) return undefined;
  const combined = `${entry.title}\n${entry.body}`;
  if (TRANSIENT_CHANGELOG_RE.test(combined)) {
    return "包含一次性改动流水/临时进度措辞，可直接查阅 git 历史。";
  }
  if (CODE_INVENTORY_PHRASE_RE.test(combined)) {
    return "疑似代码结构复述或文件清单，可直接查阅源码而非占用长期记忆。";
  }
  const uniquePaths = new Set([...combined.matchAll(CODE_FILE_PATH_RE)].map((m) => m[0]!.toLowerCase()));
  if (uniquePaths.size >= 4 && entry.kind !== "pitfall") {
    return `正文罗列了 ${uniquePaths.size} 个源码文件路径，疑似代码清单而非原子经验。`;
  }
  const codeSpans = combined.match(/`[A-Za-z_][A-Za-z0-9_.()]{2,}`/gu) ?? [];
  if (codeSpans.length >= 6 && IMPLEMENTATION_WALKTHROUGH_RE.test(combined) && entry.kind !== "pitfall") {
    return "正文包含大量代码符号与实现流程复述，可直接看源码确认。";
  }
  return undefined;
}

export function analyzeMemoryHealth(entries: readonly MemoryEntry[], input: MemoryHealthInput): MemoryHealth {
  const budget = input.indexBudget ?? MEMORY_SNAPSHOT_BUDGET_CHARS;
  const now = input.now ?? Date.now();
  const byKind: Record<MemoryKind, number> = {
    preference: 0,
    decision: 0,
    pitfall: 0,
    fact: 0,
    workflow: 0
  };
  let active = 0;
  let pinned = 0;
  let archived = 0;
  let superseded = 0;
  let chars = 0;

  const activeEntries: MemoryEntry[] = [];
  for (const entry of entries) {
    chars += entry.title.length + entry.body.length;
    if (entry.status === "active") {
      active += 1;
      byKind[entry.kind] += 1;
      if (entry.pinned) pinned += 1;
      activeEntries.push(entry);
    } else if (entry.status === "archived") {
      archived += 1;
    } else {
      superseded += 1;
    }
  }

  const issues: MemoryHealthIssue[] = [];

  if (input.indexChars > budget * 0.9) {
    issues.push({
      kind: "index-pressure",
      severity: "warn",
      message: `冻结索引已占 ${input.indexChars.toLocaleString("en-US")} / ${budget.toLocaleString("en-US")} 字（超过 90%）。`,
      suggestion: "归档不再活跃的条目或取消低频置顶，避免新记忆被挤出索引。"
    });
  }

  if (pinned >= MEMORY_PINNED_MAX_PER_LIBRARY) {
    issues.push({
      kind: "pinned-pressure",
      severity: "warn",
      message: `常驻置顶已达上限（${pinned} / ${MEMORY_PINNED_MAX_PER_LIBRARY} 条）。`,
      suggestion: "只保留每会话都必用的高危红线或核心偏好，其余取消置顶走按需检索。"
    });
  }

  const seen: Array<{ entry: MemoryEntry; tokens: Set<string> }> = [];
  const duplicates: MemoryDuplicateGroup[] = [];
  const reportedPairs = new Set<string>();

  for (const entry of activeEntries) {
    if (input.anchorExists && entry.anchors.length > 0) {
      const missing = entry.anchors.filter((anchor) => !input.anchorExists!(anchor));
      if (missing.length > 0) {
        issues.push({
          kind: "missing-anchor",
          severity: "warn",
          entryId: entry.id,
          title: entry.title,
          message: `关联代码路径已不存在：${missing.join("、")}。`,
          suggestion: "核实该事实是否已随代码移除；若已失效请归档，否则更新锚点路径。"
        });
      }
    }

    const codeDetailReason = detectCodeDetailSuspect(entry);
    if (codeDetailReason) {
      issues.push({
        kind: "code-detail-suspect",
        severity: "info",
        entryId: entry.id,
        title: entry.title,
        message: codeDetailReason,
        suggestion: "代码实现细节可直接看原文件；若不含跨会话决策/踩坑经验请归档，否则提炼为结论与坑点。"
      });
    }

    const ageDays = Math.max(0, Math.floor((now - entry.createdAt) / 86_400_000));
    if (!entry.pinned && entry.useCount === 0 && ageDays >= MEMORY_UNUSED_STALE_DAYS) {
      issues.push({
        kind: "unused",
        severity: "info",
        entryId: entry.id,
        title: entry.title,
        message: `创建已 ${ageDays} 天，从未被检索或读取过。`,
        suggestion: "确认未来是否还会用到；若已过时直接归档，或补充更准确的检索关键词。"
      });
    }

    const tokens = tokenizeMemorySimilarity(`${entry.title}\n${entry.keywords.join(" ")}`);
    for (const other of seen) {
      const score = tokenSimilarity(tokens, other.tokens);
      if (score < MEMORY_DEDUPE_SIMILARITY_THRESHOLD) continue;
      const pairKey = [entry.id, other.entry.id].sort().join("|");
      if (reportedPairs.has(pairKey)) continue;
      reportedPairs.add(pairKey);
      duplicates.push({
        ids: [other.entry.id, entry.id],
        titles: [other.entry.title, entry.title],
        score: Math.round(score * 100) / 100
      });
      issues.push({
        kind: "duplicate",
        severity: "info",
        entryId: entry.id,
        title: entry.title,
        message: `与「${other.entry.title}」（${other.entry.id}）高度重叠（相似度 ${Math.round(score * 100)}%）。`,
        suggestion: "合并为一条更精炼的记忆，或用 supersedes 标记取代关系。"
      });
    }
    seen.push({ entry, tokens });
  }

  issues.sort((left, right) => (left.severity === right.severity ? 0 : left.severity === "warn" ? -1 : 1));
  return {
    total: entries.length,
    active,
    pinned,
    archived,
    superseded,
    chars,
    byKind,
    indexChars: input.indexChars,
    indexBudget: budget,
    issues,
    duplicates,
    checkedAt: now
  };
}
