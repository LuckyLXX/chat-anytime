import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type {
  AgentProfile,
  AutomationRunRecord,
  PersonalDispatchIntelAgent,
  SessionSummary
} from "../shared/protocol.js";
import { normalizePersonalWorkspaceKey, PERSONAL_BUILTIN_AGENT_ID } from "../shared/personal.js";
import { isTransientAutomationError } from "./personal-reliability.js";

/**
 * 个人总控派单智能：运行结局分类、时间衰减聚合、常用助手排序、热区/近期任务/避坑提取，
 * 以及 Phase 2 独立持久聚合（`<agentDir>/pidesktop-personal/dispatch-stats.json`）。
 *
 * 严格约束：
 * - 不进 settings.json，不改路由表、不改权限；
 * - 所有核心算法为确定性纯函数，权重集中在常量表；
 * - 落盘使用 tmp+rename 原子写 + 2 秒防抖，损坏自动备份 `.bak` 并从运行记录重建。
 */

export const DAY_MS = 86_400_000;
export const DECAY_HALF_LIFE_DAYS = 30;
export const HOT_DIRS_WINDOW_DAYS = 14;
export const NOTES_WINDOW_DAYS = 30;
export const CIRCUIT_BREAKER_WINDOW_MS = 24 * 3_600_000;
export const FINALIZE_AGE_MS = 24 * 3_600_000;
export const QUICK_CANCEL_THRESHOLD_MS = 60_000;
export const MAX_INGESTED_RUN_IDS = 1_000;
export const PAIR_CAPACITY_CAP = 30;
export const PERSIST_DEBOUNCE_MS = 2_000;

export const PERM_BLOCKED_RE = /read-only|只读|权限|拦截|approval/iu;

export type DispatchSignalKind =
  | "transient"
  | "cron"
  | "perm_blocked"
  | "handback"
  | "quick_cancel"
  | "reworked"
  | "approved"
  | "ok"
  | "partial"
  | "dropped"
  | "soft_fail"
  | "neutral";

export const DISPATCH_SIGNAL_WEIGHTS: Readonly<Record<DispatchSignalKind, { succ: number; fail: number; use: number }>> = {
  transient: { succ: 0, fail: 0, use: 0 },
  cron: { succ: 0, fail: 0, use: 0.3 },
  perm_blocked: { succ: 0, fail: 0, use: 1 },
  handback: { succ: 0, fail: 1.0, use: 1 },
  quick_cancel: { succ: 0, fail: 1.0, use: 1 },
  reworked: { succ: 0, fail: 0.7, use: 1 },
  approved: { succ: 1.0, fail: 0, use: 1 },
  ok: { succ: 0.8, fail: 0, use: 1 },
  partial: { succ: 0.4, fail: 0, use: 1 },
  dropped: { succ: 0, fail: 0, use: 1 },
  soft_fail: { succ: 0, fail: 0.5, use: 1 },
  neutral: { succ: 0, fail: 0, use: 1 }
};

export const WORKBENCH_SESSION_PRIOR = {
  minMessages: 4,
  use: 0.5,
  succ: 0.3
} as const;

export const CIRCUIT_BREAKER_MULTIPLIER = 0.3;

export interface RunDispatchSignal {
  kind: DispatchSignalKind;
  succ: number;
  fail: number;
  use: number;
  note?: string;
}

export interface PersistedPairStats {
  uses: number;
  succ: number;
  fail: number;
  asOf: number;
  lastAt: number;
  recentKinds: string[];
}

export interface PersistedWorkspaceNote {
  text: string;
  at: number;
  kind: "handback" | "perm";
}

export interface PersistedWorkspaceStats {
  workspace?: string;
  hotDirs: Record<string, number>;
  recentTasks: string[];
  notes: PersistedWorkspaceNote[];
  asOf: number;
}

export interface DispatchStatsFileV1 {
  version: 1;
  ingested: string[];
  pairs: Record<string, Record<string, PersistedPairStats>>;
  workspaces: Record<string, PersistedWorkspaceStats>;
}

export interface WorkspaceDispatchIntel {
  wsKey: string;
  workspace?: string;
  topAgents: PersonalDispatchIntelAgent[];
  hotDirs: string[];
  recentTasks: string[];
  notes: string[];
  activity: number;
}

export interface DispatchIntelSnapshotInput {
  runs: readonly AutomationRunRecord[];
  sessions: readonly SessionSummary[];
  agents: readonly AgentProfile[];
  allowList?: readonly string[];
  now?: number;
  persisted?: DispatchStatsFileV1;
}

export function dispatchStatsPath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "dispatch-stats.json");
}

function clipText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

export function decayWeight(ageMs: number, halfLifeDays = DECAY_HALF_LIFE_DAYS): number {
  if (ageMs <= 0) return 1;
  const ageDays = ageMs / DAY_MS;
  return Math.pow(0.5, ageDays / halfLifeDays);
}

export function runEndedAt(run: Pick<AutomationRunRecord, "startedAt" | "durationMs">): number {
  return run.startedAt + Math.max(0, run.durationMs);
}

/**
 * 将单条运行记录映射为派单学习信号（按顺序判定，命中首条即停）。
 * 不纳入统计（总控自身 / 无工作区 / skipped / delivered）时返回 undefined。
 */
export function classifyRun(run: AutomationRunRecord): RunDispatchSignal | undefined {
  if (run.agentId === PERSONAL_BUILTIN_AGENT_ID) return undefined;
  if (!run.workspace?.trim()) return undefined;
  if (run.status === "skipped" || run.status === "delivered") return undefined;

  // 1) 瞬时错误或重启中断：不算助手的锅，use 也为 0
  if (run.interrupted === true || (run.status === "error" && isTransientAutomationError(run.error))) {
    return { kind: "transient", ...DISPATCH_SIGNAL_WEIGHTS.transient };
  }

  // 定时任务非路由决策：只计弱活跃度，不参与成功率
  if (run.trigger === "cron") {
    return { kind: "cron", ...DISPATCH_SIGNAL_WEIGHTS.cron };
  }

  // 2) 权限拦截：不扣分，产出避坑提示
  if (run.workerOutcome === "blocked" && PERM_BLOCKED_RE.test(`${run.error ?? ""} ${run.preview ?? ""}`)) {
    return {
      kind: "perm_blocked",
      ...DISPATCH_SIGNAL_WEIGHTS.perm_blocked,
      note: "此区任务需写/终端权限"
    };
  }

  // 3) 明确退单
  if (run.workerOutcome === "handback") {
    const reason = run.handbackReason?.trim();
    return {
      kind: "handback",
      ...DISPATCH_SIGNAL_WEIGHTS.handback,
      ...(reason ? { note: clipText(reason, 50) } : {})
    };
  }

  // 4) 秒取消（< 60s 且非超时）
  if (run.status === "aborted" && run.durationMs < QUICK_CANCEL_THRESHOLD_MS && run.timedOut !== true) {
    return { kind: "quick_cancel", ...DISPATCH_SIGNAL_WEIGHTS.quick_cancel };
  }

  // 5) 被打回返工
  if (run.reviewState === "reworked") {
    return { kind: "reworked", ...DISPATCH_SIGNAL_WEIGHTS.reworked };
  }

  // 6) 用户手动验收通过
  if (run.status === "ok" && run.reviewState === "approved" && typeof run.reviewedAt === "number" && run.reviewedAt > 0) {
    return { kind: "approved", ...DISPATCH_SIGNAL_WEIGHTS.approved };
  }

  // 7) 正常完成（自动归档或尚未验收）
  if (run.status === "ok" && (run.workerOutcome === undefined || run.workerOutcome === "ready")) {
    return { kind: "ok", ...DISPATCH_SIGNAL_WEIGHTS.ok };
  }

  // 8) 阶段性进展
  if (run.workerOutcome === "partial") {
    return { kind: "partial", ...DISPATCH_SIGNAL_WEIGHTS.partial };
  }

  // 9) 核对后无需改动（中性）
  if (run.workerOutcome === "dropped") {
    return { kind: "dropped", ...DISPATCH_SIGNAL_WEIGHTS.dropped };
  }

  // 10) 非权限阻塞 / 超时 / 其他错误
  if (run.workerOutcome === "blocked" || run.timedOut === true || run.status === "error") {
    return { kind: "soft_fail", ...DISPATCH_SIGNAL_WEIGHTS.soft_fail };
  }

  // 11) 其他中止（原因不明，中性）
  return { kind: "neutral", ...DISPATCH_SIGNAL_WEIGHTS.neutral };
}

/** 判定一条运行记录是否已进入终态（可安全摄入 dispatch-stats.json，避免先加分后被打回）。 */
export function isRunFinalForIntel(run: AutomationRunRecord, now: number): boolean {
  const signal = classifyRun(run);
  if (!signal) return false;
  if (run.reviewState === "approved" || run.reviewState === "reworked") return true;
  if (signal.kind === "handback" || signal.kind === "quick_cancel" || signal.kind === "transient") return true;
  return now - runEndedAt(run) >= FINALIZE_AGE_MS;
}

const IGNORED_HOT_TOP_DIRS = new Set([
  ".pidesktop",
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".cache",
  "__pycache__",
  ".venv",
  "venv"
]);

function isIgnoredHotDir(dir: string): boolean {
  const first = dir.trim().replace(/\\/gu, "/").split("/").filter(Boolean)[0];
  return Boolean(first && IGNORED_HOT_TOP_DIRS.has(first.toLowerCase()));
}

/** 从改动文件路径提取相对工作区的前两级目录；跨工作区（如 worktree 外路径）或内部构建/临时目录返回 undefined。 */
export function extractHotDir(workspace: string, filePath: string): string | undefined {
  const raw = filePath.trim();
  if (!raw) return undefined;
  let rel: string;
  if (isAbsolute(raw) || /^[a-zA-Z]:[\\/]/u.test(raw)) {
    // 统一按 POSIX 风格或 Node relative 计算相对路径（兼容 Windows 盘符大小写差异）
    const wsNorm = workspace.trim().replace(/\\/gu, "/").replace(/\/+$/u, "");
    const fileNorm = raw.replace(/\\/gu, "/");
    if (fileNorm.toLowerCase().startsWith(`${wsNorm.toLowerCase()}/`)) {
      rel = fileNorm.slice(wsNorm.length + 1);
    } else {
      rel = relative(workspace, raw).replace(/\\/gu, "/");
    }
  } else {
    rel = raw.replace(/\\/gu, "/");
  }
  rel = rel.replace(/^\.\//u, "");
  if (!rel || rel === ".." || rel.startsWith("../") || /^[a-zA-Z]:/u.test(rel)) return undefined;
  const segments = rel.split("/").filter(Boolean);
  if (segments.length <= 1) return undefined;
  if (IGNORED_HOT_TOP_DIRS.has(segments[0]!.toLowerCase())) return undefined;
  if (segments.length === 2) return segments[0];
  return `${segments[0]}/${segments[1]}`;
}

function emptyStatsFile(): DispatchStatsFileV1 {
  return {
    version: 1,
    ingested: [],
    pairs: {},
    workspaces: {}
  };
}

function decayPairTo(pair: PersistedPairStats, targetNow: number): void {
  if (targetNow <= pair.asOf) return;
  const w = decayWeight(targetNow - pair.asOf);
  pair.uses *= w;
  pair.succ *= w;
  pair.fail *= w;
  pair.asOf = targetNow;
}

function clampPairCapacity(pair: PersistedPairStats): void {
  const total = pair.uses + pair.succ + pair.fail;
  if (total > PAIR_CAPACITY_CAP) {
    const scale = PAIR_CAPACITY_CAP / total;
    pair.uses *= scale;
    pair.succ *= scale;
    pair.fail *= scale;
  }
}

function decayWorkspaceTo(ws: PersistedWorkspaceStats, targetNow: number): void {
  if (targetNow > ws.asOf) {
    const w = decayWeight(targetNow - ws.asOf, HOT_DIRS_WINDOW_DAYS);
    for (const [dir, count] of Object.entries(ws.hotDirs)) {
      const next = count * w;
      if (next < 0.05) delete ws.hotDirs[dir];
      else ws.hotDirs[dir] = next;
    }
    ws.asOf = targetNow;
  }
  const cutoff = targetNow - NOTES_WINDOW_DAYS * DAY_MS;
  ws.notes = ws.notes.filter((note) => note.at >= cutoff);
}

function formatRunNote(run: AutomationRunRecord, signal: RunDispatchSignal): PersistedWorkspaceNote | undefined {
  if (!signal.note) return undefined;
  const at = runEndedAt(run);
  if (signal.kind === "handback") {
    return { text: clipText(`「${signal.note}」`, 50), at, kind: "handback" };
  }
  if (signal.kind === "perm_blocked") {
    const agentLabel = run.agentName?.trim() || run.agentId;
    return { text: clipText(`${agentLabel} 曾受限（${signal.note}）`, 50), at, kind: "perm" };
  }
  return undefined;
}

function isSettledDispatchSignal(signal: RunDispatchSignal): boolean {
  return signal.kind !== "transient" && signal.kind !== "cron";
}

function applyRunToState(
  state: DispatchStatsFileV1,
  run: AutomationRunRecord,
  signal: RunDispatchSignal,
  now: number,
  options: { applyCapacityCap: boolean }
): void {
  const rawWs = run.workspace?.trim();
  if (!rawWs) return;
  const wsKey = normalizePersonalWorkspaceKey(rawWs);
  const runAt = runEndedAt(run);
  const effectiveNow = Math.max(now, runAt);
  const w = decayWeight(effectiveNow - runAt);

  if (signal.use > 0) {
    let wsPairs = state.pairs[wsKey];
    if (!wsPairs) {
      wsPairs = {};
      state.pairs[wsKey] = wsPairs;
    }
    let pair = wsPairs[run.agentId];
    if (!pair) {
      pair = { uses: 0, succ: 0, fail: 0, asOf: effectiveNow, lastAt: 0, recentKinds: [] };
      wsPairs[run.agentId] = pair;
    } else {
      decayPairTo(pair, effectiveNow);
    }

    pair.uses += signal.use * w;
    pair.succ += signal.succ * w;
    pair.fail += signal.fail * w;

    if (isSettledDispatchSignal(signal)) {
      if (runAt >= pair.lastAt) {
        pair.lastAt = runAt;
        pair.recentKinds = [...pair.recentKinds, signal.kind].slice(-2);
      } else if (pair.recentKinds.length < 2) {
        pair.recentKinds = [signal.kind, ...pair.recentKinds].slice(-2);
      }
    }

    if (options.applyCapacityCap) {
      clampPairCapacity(pair);
    }
  }

  let ws = state.workspaces[wsKey];
  if (!ws) {
    ws = { workspace: rawWs, hotDirs: {}, recentTasks: [], notes: [], asOf: effectiveNow };
    state.workspaces[wsKey] = ws;
  } else {
    if (!ws.workspace) ws.workspace = rawWs;
    decayWorkspaceTo(ws, effectiveNow);
  }

  // 热区：近 14 天成功派单的 changedFiles
  if (
    (signal.kind === "ok" || signal.kind === "approved" || signal.kind === "partial")
    && run.changedFiles && run.changedFiles.length > 0
    && effectiveNow - runAt <= HOT_DIRS_WINDOW_DAYS * DAY_MS
  ) {
    const dirWeight = decayWeight(effectiveNow - runAt, HOT_DIRS_WINDOW_DAYS);
    for (const file of run.changedFiles) {
      const dir = extractHotDir(rawWs, file.path);
      if (!dir) continue;
      ws.hotDirs[dir] = (ws.hotDirs[dir] ?? 0) + dirWeight;
    }
  }

  // 近期任务：近期 ok / approved 派单 taskName 去重（最新在前，上限 3 条 × 20 字）
  if ((signal.kind === "ok" || signal.kind === "approved") && run.taskName?.trim()) {
    const title = clipText(run.taskName, 20);
    if (title) {
      ws.recentTasks = [title, ...ws.recentTasks.filter((t) => t !== title)].slice(0, 3);
    }
  }

  // 避坑提示：近 30 天 handback / perm_blocked，新的在前，上限 2 条
  const note = formatRunNote(run, signal);
  if (note && effectiveNow - note.at <= NOTES_WINDOW_DAYS * DAY_MS) {
    const merged = [note, ...ws.notes.filter((existing) => existing.text !== note.text)]
      .sort((a, b) => b.at - a.at)
      .slice(0, 4);
    ws.notes = merged;
  }
}

function cloneStatsFile(source?: DispatchStatsFileV1): DispatchStatsFileV1 {
  if (!source) return emptyStatsFile();
  const pairs: DispatchStatsFileV1["pairs"] = {};
  for (const [wsKey, agentMap] of Object.entries(source.pairs)) {
    const copyMap: Record<string, PersistedPairStats> = {};
    for (const [agentId, pair] of Object.entries(agentMap)) {
      copyMap[agentId] = {
        uses: pair.uses,
        succ: pair.succ,
        fail: pair.fail,
        asOf: pair.asOf,
        lastAt: pair.lastAt,
        recentKinds: [...pair.recentKinds]
      };
    }
    pairs[wsKey] = copyMap;
  }
  const workspaces: DispatchStatsFileV1["workspaces"] = {};
  for (const [wsKey, ws] of Object.entries(source.workspaces)) {
    workspaces[wsKey] = {
      ...(ws.workspace ? { workspace: ws.workspace } : {}),
      hotDirs: { ...ws.hotDirs },
      recentTasks: [...ws.recentTasks],
      notes: ws.notes.map((n) => ({ ...n })),
      asOf: ws.asOf
    };
  }
  return {
    version: 1,
    ingested: [...source.ingested],
    pairs,
    workspaces
  };
}

/**
 * 计算每个工作区的派单画像（常用助手 Top 3 + 避坑 + 热区 + 近期任务 + 活跃度）。
 * 纯函数：若提供 `persisted`，在持久聚合基线上叠加未摄入的实时 `runs` 与工作台 `sessions` 先验。
 */
export function computeDispatchIntelSnapshot(
  input: DispatchIntelSnapshotInput
): Map<string, WorkspaceDispatchIntel> {
  const now = input.now ?? Date.now();
  const state = cloneStatsFile(input.persisted);
  const ingestedSet = new Set(state.ingested);

  // 先将持久态惰性衰减到当前时刻
  for (const agentMap of Object.values(state.pairs)) {
    for (const pair of Object.values(agentMap)) {
      decayPairTo(pair, now);
    }
  }
  for (const ws of Object.values(state.workspaces)) {
    decayWorkspaceTo(ws, now);
  }

  // 1) 叠加未摄入的运行记录（按结束时间升序，确保 recentKinds 与 recentTasks 顺序正确）
  const pendingRuns = input.runs
    .filter((run) => !ingestedSet.has(run.id))
    .slice()
    .sort((a, b) => runEndedAt(a) - runEndedAt(b));

  for (const run of pendingRuns) {
    const signal = classifyRun(run);
    if (!signal) continue;
    applyRunToState(state, run, signal, now, { applyCapacityCap: false });
  }

  // 记录纯派单阶段的反馈量（用于区分「工作台常用」与「样本少」）
  const dispatchFeedbackByPair = new Map<string, number>();
  for (const [wsKey, agentMap] of Object.entries(state.pairs)) {
    for (const [agentId, pair] of Object.entries(agentMap)) {
      dispatchFeedbackByPair.set(`${wsKey}\0${agentId}`, pair.succ + pair.fail);
    }
  }

  // 2) 叠加工作台会话先验（实时计算，不落盘，不污染熔断用的 lastAt/recentKinds）
  const sessionUsesByPair = new Map<string, number>();
  const sessionLastAtByPair = new Map<string, number>();
  for (const session of input.sessions) {
    if (session.origin) continue;
    if (!session.agentId || session.agentId === PERSONAL_BUILTIN_AGENT_ID) continue;
    if (session.messageCount < WORKBENCH_SESSION_PRIOR.minMessages) continue;
    if (session.workspaceMissing) continue;
    const rawWs = session.workspace?.trim();
    if (!rawWs) continue;
    const wsKey = normalizePersonalWorkspaceKey(rawWs);
    const w = decayWeight(now - session.modifiedAt);
    const addUse = WORKBENCH_SESSION_PRIOR.use * w;
    const addSucc = WORKBENCH_SESSION_PRIOR.succ * w;

    let wsPairs = state.pairs[wsKey];
    if (!wsPairs) {
      wsPairs = {};
      state.pairs[wsKey] = wsPairs;
    }
    let pair = wsPairs[session.agentId];
    if (!pair) {
      pair = { uses: 0, succ: 0, fail: 0, asOf: now, lastAt: 0, recentKinds: [] };
      wsPairs[session.agentId] = pair;
    }
    pair.uses += addUse;
    pair.succ += addSucc;

    const pairKey = `${wsKey}\0${session.agentId}`;
    sessionUsesByPair.set(pairKey, (sessionUsesByPair.get(pairKey) ?? 0) + addUse);
    sessionLastAtByPair.set(pairKey, Math.max(sessionLastAtByPair.get(pairKey) ?? 0, session.modifiedAt));

    if (!state.workspaces[wsKey]) {
      state.workspaces[wsKey] = { workspace: rawWs, hotDirs: {}, recentTasks: [], notes: [], asOf: now };
    } else if (!state.workspaces[wsKey]!.workspace) {
      state.workspaces[wsKey]!.workspace = rawWs;
    }
  }

  // 3) 过滤可用助手（排除已删除、已归档、总控自身及白名单外助手）
  const allowSet = input.allowList && input.allowList.length > 0 ? new Set(input.allowList) : undefined;
  const activeAgentById = new Map<string, AgentProfile>();
  for (const agent of input.agents) {
    if (agent.archived || agent.id === PERSONAL_BUILTIN_AGENT_ID) continue;
    if (allowSet && !allowSet.has(agent.id)) continue;
    activeAgentById.set(agent.id, agent);
  }

  // 4) 汇总每个工作区的 Top 3 助手、热区、近期任务、避坑提示与活跃度
  const allWsKeys = new Set<string>([
    ...Object.keys(state.pairs),
    ...Object.keys(state.workspaces)
  ]);

  const result = new Map<string, WorkspaceDispatchIntel>();
  for (const wsKey of allWsKeys) {
    const wsPairs = state.pairs[wsKey] ?? {};
    const wsMeta = state.workspaces[wsKey];

    let activity = 0;
    const ranked: Array<{ agent: PersonalDispatchIntelAgent; score: number; sortAt: number }> = [];

    for (const [agentId, pair] of Object.entries(wsPairs)) {
      activity += pair.uses;
      const profile = activeAgentById.get(agentId);
      if (!profile) continue;
      if (pair.uses <= 0.001) continue;
      // 仅有失败/退单、毫无正向实绩的助手不进入「常用助手」推荐（回归旧 bug）
      if (pair.fail > 0 && pair.succ <= 0) continue;

      const laplaceRate = (pair.succ + 1) / (pair.succ + pair.fail + 2);
      let score = laplaceRate * Math.log2(1 + pair.uses);

      const recent2 = pair.recentKinds.slice(-2);
      const isHandbackTripped =
        recent2.length >= 2
        && recent2.every((k) => k === "handback" || k === "quick_cancel")
        && pair.lastAt > 0
        && now - pair.lastAt <= CIRCUIT_BREAKER_WINDOW_MS;

      if (isHandbackTripped) {
        score *= CIRCUIT_BREAKER_MULTIPLIER;
      }

      const feedbackTotal = pair.succ + pair.fail;
      const pairKey = `${wsKey}\0${agentId}`;
      const sessionUses = sessionUsesByPair.get(pairKey) ?? 0;
      const dispatchFeedback = dispatchFeedbackByPair.get(pairKey) ?? 0;
      const rate = feedbackTotal >= 2 ? Math.max(0, Math.min(1, pair.succ / feedbackTotal)) : undefined;
      const hint: PersonalDispatchIntelAgent["hint"] = rate === undefined
        ? (sessionUses > 0 && dispatchFeedback < 1 ? "workbench" : "low-sample")
        : undefined;

      ranked.push({
        agent: {
          id: profile.id,
          name: profile.name,
          uses: Math.max(1, Math.round(pair.uses)),
          ...(rate !== undefined ? { rate } : {}),
          ...(hint ? { hint } : {}),
          ...(isHandbackTripped ? { warn: "handback" as const } : {})
        },
        score,
        sortAt: Math.max(pair.lastAt, sessionLastAtByPair.get(pairKey) ?? 0)
      });
    }

    ranked.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score;
      if (b.sortAt !== a.sortAt) return b.sortAt - a.sortAt;
      return a.agent.id.localeCompare(b.agent.id);
    });

    const topAgents = ranked.slice(0, 3).map((item) => item.agent);

    const hotDirs = wsMeta
      ? Object.entries(wsMeta.hotDirs)
          .filter(([, count]) => count >= 0.05)
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 3)
          .map(([dir]) => dir)
      : [];

    const recentTasks = wsMeta ? wsMeta.recentTasks.slice(0, 3) : [];

    const notesCutoff = now - NOTES_WINDOW_DAYS * DAY_MS;
    const notes = wsMeta
      ? wsMeta.notes
          .filter((n) => n.at >= notesCutoff)
          .sort((a, b) => b.at - a.at)
          .map((n) => n.text)
          .filter((text, index, arr) => arr.indexOf(text) === index)
          .slice(0, 2)
      : [];

    if (topAgents.length === 0 && hotDirs.length === 0 && recentTasks.length === 0 && notes.length === 0 && activity <= 0.001) {
      continue;
    }

    result.set(wsKey, {
      wsKey,
      ...(wsMeta?.workspace ? { workspace: wsMeta.workspace } : {}),
      topAgents,
      hotDirs,
      recentTasks,
      notes,
      activity
    });
  }

  return result;
}

function validateStatsFile(raw: unknown): DispatchStatsFileV1 | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return undefined;
  if (!Array.isArray(obj.ingested)) return undefined;
  if (!obj.pairs || typeof obj.pairs !== "object" || Array.isArray(obj.pairs)) return undefined;
  if (!obj.workspaces || typeof obj.workspaces !== "object" || Array.isArray(obj.workspaces)) return undefined;

  const ingested = obj.ingested
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(-MAX_INGESTED_RUN_IDS);

  const pairs: DispatchStatsFileV1["pairs"] = {};
  for (const [wsKey, rawAgents] of Object.entries(obj.pairs as Record<string, unknown>)) {
    if (!rawAgents || typeof rawAgents !== "object" || Array.isArray(rawAgents)) continue;
    const agentMap: Record<string, PersistedPairStats> = {};
    for (const [agentId, rawPair] of Object.entries(rawAgents as Record<string, unknown>)) {
      if (!rawPair || typeof rawPair !== "object" || Array.isArray(rawPair)) continue;
      const p = rawPair as Record<string, unknown>;
      const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback);
      agentMap[agentId] = {
        uses: num(p.uses),
        succ: num(p.succ),
        fail: num(p.fail),
        asOf: num(p.asOf),
        lastAt: num(p.lastAt),
        recentKinds: Array.isArray(p.recentKinds)
          ? p.recentKinds.filter((k): k is string => typeof k === "string").slice(-2)
          : []
      };
    }
    if (Object.keys(agentMap).length > 0) pairs[wsKey] = agentMap;
  }

  const workspaces: DispatchStatsFileV1["workspaces"] = {};
  for (const [wsKey, rawWs] of Object.entries(obj.workspaces as Record<string, unknown>)) {
    if (!rawWs || typeof rawWs !== "object" || Array.isArray(rawWs)) continue;
    const w = rawWs as Record<string, unknown>;
    const hotDirs: Record<string, number> = {};
    if (w.hotDirs && typeof w.hotDirs === "object" && !Array.isArray(w.hotDirs)) {
      for (const [dir, count] of Object.entries(w.hotDirs as Record<string, unknown>)) {
        if (typeof count === "number" && Number.isFinite(count) && count > 0 && !isIgnoredHotDir(dir)) {
          hotDirs[dir] = count;
        }
      }
    }
    const recentTasks = Array.isArray(w.recentTasks)
      ? w.recentTasks.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 3)
      : [];
    const notes: PersistedWorkspaceNote[] = [];
    if (Array.isArray(w.notes)) {
      for (const rawNote of w.notes) {
        if (!rawNote || typeof rawNote !== "object") continue;
        const n = rawNote as Record<string, unknown>;
        if (
          typeof n.text === "string"
          && n.text.trim()
          && typeof n.at === "number"
          && Number.isFinite(n.at)
          && (n.kind === "handback" || n.kind === "perm")
        ) {
          notes.push({ text: n.text.trim(), at: n.at, kind: n.kind });
        }
      }
    }
    workspaces[wsKey] = {
      ...(typeof w.workspace === "string" && w.workspace.trim() ? { workspace: w.workspace.trim() } : {}),
      hotDirs,
      recentTasks,
      notes: notes.slice(0, 4),
      asOf: typeof w.asOf === "number" && Number.isFinite(w.asOf) ? w.asOf : 0
    };
  }

  return { version: 1, ingested, pairs, workspaces };
}

function writeStatsFileAtomic(filePath: string, data: DispatchStatsFileV1): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

export interface PersonalDispatchIntelStore {
  /** 扫描未摄入且已到终态的运行记录，增量写入持久聚合（幂等，2 秒防抖原子写）。 */
  ingestFinal(runs: readonly AutomationRunRecord[], now?: number, options?: { forceAllFinal?: boolean }): number;
  /** 基于持久聚合 + 未摄入实时运行 + 工作台会话先验计算各工作区派单画像。 */
  snapshot(input: Omit<DispatchIntelSnapshotInput, "persisted">): Map<string, WorkspaceDispatchIntel>;
  /** 清空持久学习数据（不改路由表与会话），并将当前运行记录记为已处理避免重启后回填旧账。 */
  reset(currentRuns?: readonly AutomationRunRecord[], now?: number): void;
  /** 立即落盘待写入防抖缓冲（进程退出前调用）。 */
  flush(): void;
  /** 当前持久态版本号（供外层缓存失效判定）。 */
  revision(): number;
  /** 返回只读持久态副本（测试与诊断用）。 */
  getState(): DispatchStatsFileV1;
}

export interface CreateDispatchIntelStoreOptions {
  debounceMs?: number;
  now?: number;
}

/**
 * 创建 Phase 2 持久化派单学习存储（`<agentDir>/pidesktop-personal/dispatch-stats.json`）。
 * - 文件不存在时，自动用 `initialRuns` 冷启动回填（全部视为终态）；
 * - 文件损坏时，改名为 `.bak` 后从 `initialRuns` 重建。
 */
export function createPersonalDispatchIntelStore(
  agentDir: string,
  initialRuns: readonly AutomationRunRecord[] = [],
  options: CreateDispatchIntelStoreOptions = {}
): PersonalDispatchIntelStore {
  const filePath = dispatchStatsPath(agentDir);
  const debounceMs = options.debounceMs ?? PERSIST_DEBOUNCE_MS;
  let state: DispatchStatsFileV1 = emptyStatsFile();
  let ingestedSet = new Set<string>();
  let rev = 1;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const persistNow = (): void => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    dirty = false;
    try {
      writeStatsFileAtomic(filePath, state);
    } catch {
      // 落盘失败保持内存态可用，不阻断派单主路径
    }
  };

  const schedulePersist = (): void => {
    dirty = true;
    if (debounceMs <= 0) {
      persistNow();
      return;
    }
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      if (dirty) persistNow();
    }, debounceMs);
    saveTimer.unref?.();
  };

  const ingestInternal = (
    runs: readonly AutomationRunRecord[],
    now: number,
    forceAllFinal: boolean,
    persistMode: "debounce" | "immediate"
  ): number => {
    const candidates = runs
      .filter((run) => !ingestedSet.has(run.id))
      .slice()
      .sort((a, b) => runEndedAt(a) - runEndedAt(b));

    let added = 0;
    for (const run of candidates) {
      const signal = classifyRun(run);
      if (!signal) continue;
      if (!forceAllFinal && !isRunFinalForIntel(run, now)) continue;
      applyRunToState(state, run, signal, now, { applyCapacityCap: true });
      state.ingested.push(run.id);
      ingestedSet.add(run.id);
      if (state.ingested.length > MAX_INGESTED_RUN_IDS) {
        state.ingested = state.ingested.slice(-MAX_INGESTED_RUN_IDS);
        ingestedSet = new Set(state.ingested);
      }
      added += 1;
    }

    if (added > 0) {
      rev += 1;
      if (persistMode === "immediate") persistNow();
      else schedulePersist();
    }
    return added;
  };

  // 初始化：读盘、冷启动回填或损坏恢复
  const initNow = options.now ?? Date.now();
  if (!existsSync(filePath)) {
    state = emptyStatsFile();
    ingestedSet = new Set();
    if (initialRuns.length > 0) {
      ingestInternal(initialRuns, initNow, true, "immediate");
    }
  } else {
    let loaded: DispatchStatsFileV1 | undefined;
    try {
      const raw = readFileSync(filePath, "utf8");
      loaded = validateStatsFile(JSON.parse(raw) as unknown);
    } catch {
      loaded = undefined;
    }
    if (loaded) {
      state = loaded;
      ingestedSet = new Set(state.ingested);
    } else {
      // 损坏恢复：改名 .bak 并从运行记录重建
      try {
        renameSync(filePath, `${filePath}.bak`);
      } catch {
        // best-effort
      }
      state = emptyStatsFile();
      ingestedSet = new Set();
      ingestInternal(initialRuns, initNow, true, "immediate");
      // 若 initialRuns 为空也写回一份干净结构，避免下次启动再次报错
      if (state.ingested.length === 0) persistNow();
    }
  }

  return {
    ingestFinal(runs, now = Date.now(), ingestOpts) {
      return ingestInternal(runs, now, ingestOpts?.forceAllFinal === true, "debounce");
    },
    snapshot(input) {
      return computeDispatchIntelSnapshot({
        ...input,
        persisted: state
      });
    },
    reset(currentRuns = [], _now = Date.now()) {
      const seen = new Set<string>();
      const ignoredIds: string[] = [];
      for (const run of currentRuns) {
        if (!run.id || seen.has(run.id)) continue;
        seen.add(run.id);
        ignoredIds.push(run.id);
      }
      state = {
        version: 1,
        ingested: ignoredIds.slice(-MAX_INGESTED_RUN_IDS),
        pairs: {},
        workspaces: {}
      };
      ingestedSet = new Set(state.ingested);
      rev += 1;
      persistNow();
    },
    flush() {
      if (dirty || saveTimer) persistNow();
    },
    revision() {
      return rev;
    },
    getState() {
      return cloneStatsFile(state);
    }
  };
}
