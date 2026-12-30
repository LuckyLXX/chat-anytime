import { normalizePersonalWorkspaceKey, PERSONAL_BUILTIN_AGENT_ID } from "./personal.js";

/**
 * 个人总控 `@助手` / `@项目` / `@规则:` 确定性直呼解析与补全候选构建器（前后端共用纯模块）。
 *
 * 设计红线：
 * - 只匹配句首 `@`（绝不误触正文中的邮箱 `foo@bar.com` 或普通 `@` 字符）；
 * - 严格遵守未归档 + `allowedAgentIds` 白名单，禁止直呼总控自身；
 * - 零外部依赖、零磁盘 IO，确保 Renderer 补全与 Main 运行时拦截口径 100% 一致。
 */

export interface PersonalMentionAgentCandidate {
  id: string;
  name: string;
  description?: string;
  avatar?: string;
  archived?: boolean;
  boundWorkspace?: string;
}

export interface PersonalMentionRouteCandidate {
  id: string;
  name: string;
  aliases: string[];
  workspace: string;
  agentId?: string;
}

export interface PersonalMentionRuleCandidate {
  id: string;
  name: string;
  agentId?: string;
  workspace?: string;
  enabled?: boolean;
}

export interface PersonalMentionCandidates {
  agents: readonly PersonalMentionAgentCandidate[];
  routes?: readonly PersonalMentionRouteCandidate[];
  rules?: readonly PersonalMentionRuleCandidate[];
  allowedAgentIds?: readonly string[];
  personalAgentId?: string;
}

export type ParsedPersonalDirectMention =
  | {
      kind: "agent";
      agent: PersonalMentionAgentCandidate;
      /** 句首连写多个 `@助手`（如 `@勾勾 @离歌 在干嘛呢`）时的其余专职助手。 */
      extraAgents?: PersonalMentionAgentCandidate[];
      route?: PersonalMentionRouteCandidate;
      prompt: string;
      rawMention: string;
    }
  | {
      kind: "rule";
      rule: PersonalMentionRuleCandidate;
      prompt: string;
      rawMention: string;
    };

export type PersonalMentionMenuItem =
  | { kind: "agent"; key: string; label: string; insertText: string; description: string; agent: PersonalMentionAgentCandidate }
  | { kind: "route"; key: string; label: string; insertText: string; description: string; route: PersonalMentionRouteCandidate }
  | { kind: "rule"; key: string; label: string; insertText: string; description: string; rule: PersonalMentionRuleCandidate };

export interface PersonalMentionMenuGroup {
  key: "agent" | "route" | "rule";
  title: string;
  items: PersonalMentionMenuItem[];
}

const RULE_PREFIX_RE = /^@(?:规则|rule)\s*[:：]\s*/iu;
/** 句首 `@目标` 之后的合法边界：空白、中英文冒号/逗号或行尾（防 `@name.com` / `@name@host` 误判）。 */
const BOUNDARY_AFTER_MENTION_RE = /^[\s:：,，]/u;
const STRIP_SEPARATOR_RE = /^[\s:：,，]+/u;

/** 过滤当前允许通过 `@助手` 直呼的专职助手列表（排除归档、总控自身与白名单外助手）。 */
export function filterDirectMentionAgents(
  candidates: Pick<PersonalMentionCandidates, "agents" | "allowedAgentIds" | "personalAgentId">
): PersonalMentionAgentCandidate[] {
  const allowSet = candidates.allowedAgentIds && candidates.allowedAgentIds.length > 0
    ? new Set(candidates.allowedAgentIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
    : undefined;
  const selfId = (candidates.personalAgentId ?? PERSONAL_BUILTIN_AGENT_ID).trim().toLowerCase();
  const seen = new Set<string>();
  const out: PersonalMentionAgentCandidate[] = [];
  for (const agent of candidates.agents) {
    if (agent.archived) continue;
    const idKey = agent.id.trim().toLowerCase();
    if (!idKey || idKey === PERSONAL_BUILTIN_AGENT_ID || idKey === selfId) continue;
    if (allowSet && !allowSet.has(idKey)) continue;
    if (seen.has(idKey)) continue;
    seen.add(idKey);
    out.push(agent);
  }
  return out;
}

function matchLongestToken<T>(
  rest: string,
  entries: ReadonlyArray<{ token: string; item: T }>,
  requireNonEmptyTail: boolean
): { item: T; matchedToken: string; tail: string } | undefined {
  const sorted = [...entries]
    .filter((entry) => entry.token.length > 0)
    .sort((left, right) => right.token.length - left.token.length);
  const lowerRest = rest.toLowerCase();
  for (const entry of sorted) {
    const tokenLower = entry.token.toLowerCase();
    if (!lowerRest.startsWith(tokenLower)) continue;
    const after = rest.slice(entry.token.length);
    if (after.length === 0) {
      if (requireNonEmptyTail) continue;
      return { item: entry.item, matchedToken: rest.slice(0, entry.token.length), tail: "" };
    }
    if (!BOUNDARY_AFTER_MENTION_RE.test(after)) continue;
    const tail = after.replace(STRIP_SEPARATOR_RE, "").trim();
    if (requireNonEmptyTail && !tail) continue;
    return { item: entry.item, matchedToken: rest.slice(0, entry.token.length), tail };
  }
  return undefined;
}

/**
 * 确定性解析句首 `@助手` / `@助手 @项目` / `@规则:<定时名>` 直呼指令。
 *
 * - 未以 `@` 开头（如正文含邮箱 `user@example.com`）→ 返回 `undefined`；
 * - 命中白名单外或已归档助手 → 返回 `undefined`；
 * - 仅输入 `@助手` 无后续任务正文 → 返回 `undefined`（交由大管家自然对话追问）。
 */
export function parsePersonalDirectMention(
  text: string,
  candidates: PersonalMentionCandidates
): ParsedPersonalDirectMention | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("@")) return undefined;

  // 1) `@规则:<定时名>` 或 `@rule:<定时名>`
  const rulePrefix = RULE_PREFIX_RE.exec(trimmed);
  if (rulePrefix) {
    const enabledRules = (candidates.rules ?? []).filter((rule) => rule.enabled !== false && rule.name.trim().length > 0);
    if (enabledRules.length === 0) return undefined;
    const afterPrefix = trimmed.slice(rulePrefix[0].length);
    const matchedRule = matchLongestToken(
      afterPrefix,
      enabledRules.map((rule) => ({ token: rule.name.trim(), item: rule })),
      false
    );
    if (!matchedRule) return undefined;
    return {
      kind: "rule",
      rule: matchedRule.item,
      prompt: matchedRule.tail,
      rawMention: `${rulePrefix[0]}${matchedRule.matchedToken}`.trim()
    };
  }

  // 2) `@<助手名|id>`（可选后接 `@<项目路由名|别名>`）
  const allowedAgents = filterDirectMentionAgents(candidates);
  if (allowedAgents.length === 0) return undefined;
  const agentTokens: Array<{ token: string; item: PersonalMentionAgentCandidate }> = [];
  for (const agent of allowedAgents) {
    const name = agent.name.trim();
    const id = agent.id.trim();
    if (name) agentTokens.push({ token: name, item: agent });
    if (id && id.toLowerCase() !== name.toLowerCase()) agentTokens.push({ token: id, item: agent });
  }
  const afterAt = trimmed.slice(1);
  const matchedAgent = matchLongestToken(afterAt, agentTokens, true);
  if (!matchedAgent) return undefined;

  let route: PersonalMentionRouteCandidate | undefined;
  let prompt = matchedAgent.tail;
  let rawMention = `@${matchedAgent.matchedToken}`;
  const extraAgents: PersonalMentionAgentCandidate[] = [];
  const seenAgentIds = new Set<string>([matchedAgent.item.id.trim().toLowerCase()]);

  // 支持句首连写多个 `@助手`（如 `@勾勾 @离歌 在干嘛呢`），最多 4 个
  while (prompt.startsWith("@") && extraAgents.length < 3) {
    const nextAgent = matchLongestToken(prompt.slice(1), agentTokens, true);
    if (!nextAgent) break;
    const key = nextAgent.item.id.trim().toLowerCase();
    if (!seenAgentIds.has(key)) {
      seenAgentIds.add(key);
      extraAgents.push(nextAgent.item);
    }
    rawMention = `${rawMention} @${nextAgent.matchedToken}`;
    prompt = nextAgent.tail;
  }

  // 可选后续 `@<项目路由/别名>`
  if (prompt.startsWith("@") && candidates.routes && candidates.routes.length > 0) {
    const routeTokens: Array<{ token: string; item: PersonalMentionRouteCandidate }> = [];
    for (const candidateRoute of candidates.routes) {
      if (candidateRoute.name.trim()) routeTokens.push({ token: candidateRoute.name.trim(), item: candidateRoute });
      for (const alias of candidateRoute.aliases ?? []) {
        if (alias.trim()) routeTokens.push({ token: alias.trim(), item: candidateRoute });
      }
    }
    const matchedRoute = matchLongestToken(prompt.slice(1), routeTokens, true);
    if (matchedRoute) {
      route = matchedRoute.item;
      prompt = matchedRoute.tail;
      rawMention = `${rawMention} @${matchedRoute.matchedToken}`;
    }
  }

  if (!prompt.trim()) return undefined;
  return {
    kind: "agent",
    agent: matchedAgent.item,
    ...(extraAgents.length > 0 ? { extraAgents } : {}),
    ...(route ? { route } : {}),
    prompt: prompt.trim(),
    rawMention
  };
}

/** 轻量检测输入草稿句首是否已锁定某个合法专职助手（用于 Composer 胶囊态展示，无需正文非空）。 */
export function detectLeadingDirectMentionAgent(
  text: string,
  candidates: Pick<PersonalMentionCandidates, "agents" | "allowedAgentIds" | "personalAgentId">
): { agent: PersonalMentionAgentCandidate; matchedToken: string; rest: string } | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("@") || RULE_PREFIX_RE.test(trimmed)) return undefined;
  const allowedAgents = filterDirectMentionAgents(candidates);
  const agentTokens: Array<{ token: string; item: PersonalMentionAgentCandidate }> = [];
  for (const agent of allowedAgents) {
    const name = agent.name.trim();
    const id = agent.id.trim();
    if (name) agentTokens.push({ token: name, item: agent });
    if (id && id.toLowerCase() !== name.toLowerCase()) agentTokens.push({ token: id, item: agent });
  }
  const matched = matchLongestToken(trimmed.slice(1), agentTokens, false);
  if (!matched) return undefined;
  return { agent: matched.item, matchedToken: matched.matchedToken, rest: matched.tail };
}

export interface KnownWorkspaceCandidate {
  name: string;
  aliases?: readonly string[];
  workspace: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function promptContainsWorkspaceToken(prompt: string, token: string): boolean {
  const clean = token.trim();
  if (clean.length < 2) return false;
  const isAsciiWord = /^[A-Za-z0-9._-]+$/u.test(clean);
  if (isAsciiWord) {
    // 过短的纯英文词（如 "ca" / "ui"）必须命中独立词边界，防止在 "docx" / "build" 中误命中
    const re = new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRegExp(clean)}(?:$|[^A-Za-z0-9_])`, "iu");
    return re.test(prompt);
  }
  return prompt.toLowerCase().includes(clean.toLowerCase());
}

/**
 * 从自然语言任务正文中提取唯一明确提及的已知工作区（例如「看看日常工作区里访客报告…」命中「日常工作区」）。
 * 若正文同时提及两个及以上不同工作区，返回 `ambiguous: true`，避免盲猜进错目录。
 */
function matchWorkspaceInPrompt(
  prompt: string | undefined,
  candidates: readonly KnownWorkspaceCandidate[],
  usable: (path: string | undefined) => string | undefined
): { workspace?: string; ambiguous?: boolean } {
  const cleanPrompt = prompt?.trim();
  if (!cleanPrompt || candidates.length === 0) return {};
  const tokens: Array<{ token: string; workspace: string; wsKey: string }> = [];
  for (const item of candidates) {
    const valid = usable(item.workspace);
    if (!valid) continue;
    const wsKey = normalizePersonalWorkspaceKey(valid);
    const names = [item.name, ...(item.aliases ?? [])];
    for (const raw of names) {
      const clean = raw.trim();
      if (clean.length >= 2) tokens.push({ token: clean, workspace: valid, wsKey });
    }
  }
  tokens.sort((left, right) => right.token.length - left.token.length);
  const matched = new Map<string, string>();
  for (const entry of tokens) {
    if (matched.has(entry.wsKey)) continue;
    if (promptContainsWorkspaceToken(cleanPrompt, entry.token)) {
      matched.set(entry.wsKey, entry.workspace);
    }
  }
  if (matched.size === 1) return { workspace: [...matched.values()][0] };
  if (matched.size > 1) return { ambiguous: true };
  return {};
}

/**
 * 确定性解析 `@助手` 直呼的目标业务工作区（多工作区歧义时宁返回 undefined 交给管家 1 句确认，绝不盲猜乱改）：
 * 1) 消息显式携带的 `@<项目路由>`；
 * 2) 任务正文中自然语言明确提及的唯一已知工作区/路由别名（如「看看日常工作区里…」）；
 * 3) 项目路由表中绑定给该助手的**唯一**工作区；
 * 4) 该助手记录的工作区 `agentWorkspaces[agentId]`；
 * 5) 派单学习快照中该助手唯一常用或显著占优（uses ≥ 3 且 ≥ 次席 2 倍）的工作区。
 */
export function resolveDirectMentionWorkspace(input: {
  agentId: string;
  explicitRoute?: Pick<PersonalMentionRouteCandidate, "workspace">;
  prompt?: string;
  knownWorkspaces?: readonly KnownWorkspaceCandidate[];
  agentWorkspaces?: Readonly<Record<string, string>>;
  routes?: readonly PersonalMentionRouteCandidate[];
  intelWorkspaces?: ReadonlyArray<{ workspace: string; topAgents?: ReadonlyArray<{ id: string; uses: number }> }>;
  personalHomeDir: string;
  isDirectory: (path: string) => boolean;
}): string | undefined {
  const homeKey = normalizePersonalWorkspaceKey(input.personalHomeDir);
  const usable = (candidate: string | undefined): string | undefined => {
    const clean = candidate?.trim();
    if (!clean) return undefined;
    const key = normalizePersonalWorkspaceKey(clean);
    if (key === homeKey || key.startsWith(`${homeKey}/`)) return undefined;
    return input.isDirectory(clean) ? clean : undefined;
  };

  if (input.explicitRoute) {
    return usable(input.explicitRoute.workspace);
  }

  // 2) 自然语言正文中点名了已知项目路由 / 工作区名称（优先于该助手上次打开过的工程目录！）
  const allKnown: KnownWorkspaceCandidate[] = [
    ...(input.routes ?? []).map((route) => ({ name: route.name, aliases: route.aliases, workspace: route.workspace })),
    ...(input.knownWorkspaces ?? [])
  ];
  const fromPrompt = matchWorkspaceInPrompt(input.prompt, allKnown, usable);
  if (fromPrompt.ambiguous) return undefined;
  if (fromPrompt.workspace) return fromPrompt.workspace;

  // 3) 项目路由表中绑定给该助手的唯一工作区（Bot 模式显式配置优先于工程页最近打开缓存）
  const agentKey = input.agentId.trim().toLowerCase();
  const routeWorkspaces = new Map<string, string>();
  for (const route of input.routes ?? []) {
    if (route.agentId?.trim().toLowerCase() !== agentKey) continue;
    const valid = usable(route.workspace);
    if (valid) routeWorkspaces.set(normalizePersonalWorkspaceKey(valid), valid);
  }
  if (routeWorkspaces.size === 1) {
    return [...routeWorkspaces.values()][0];
  }
  if (routeWorkspaces.size > 1) {
    return undefined;
  }

  // 4) 助手记录的默认工作区（若工程页未绑定或无多路由冲突时兜底）
  const bound = usable(input.agentWorkspaces?.[input.agentId]);
  if (bound) return bound;

  const intelHits: Array<{ workspace: string; uses: number }> = [];
  for (const entry of input.intelWorkspaces ?? []) {
    const valid = usable(entry.workspace);
    if (!valid) continue;
    const matched = entry.topAgents?.find((a) => a.id.trim().toLowerCase() === agentKey);
    if (matched && matched.uses > 0) {
      intelHits.push({ workspace: valid, uses: matched.uses });
    }
  }
  intelHits.sort((left, right) => right.uses - left.uses);
  if (intelHits.length === 1) return intelHits[0]!.workspace;
  if (intelHits.length >= 2) {
    const first = intelHits[0]!;
    const second = intelHits[1]!;
    if (first.uses >= 3 && first.uses >= second.uses * 2) return first.workspace;
  }
  return undefined;
}

/** 构建 Personal 模式 Composer `@` 弹层菜单分组（专职助手 / 项目路由 / 定时规则）。 */
export function buildPersonalMentionMenuGroups(
  query: string,
  candidates: PersonalMentionCandidates
): PersonalMentionMenuGroup[] {
  const cleanQuery = query.trim().toLowerCase();
  const rulePrefixOnly = cleanQuery.startsWith("规则:") || cleanQuery.startsWith("规则：") || cleanQuery.startsWith("rule:");
  const ruleSubQuery = rulePrefixOnly ? cleanQuery.replace(/^(?:规则|rule)\s*[:：]\s*/u, "") : cleanQuery;

  const groups: PersonalMentionMenuGroup[] = [];

  if (!rulePrefixOnly) {
    const agents = filterDirectMentionAgents(candidates)
      .filter((agent) => {
        if (!cleanQuery) return true;
        return agent.name.toLowerCase().includes(cleanQuery)
          || agent.id.toLowerCase().includes(cleanQuery)
          || (agent.description?.toLowerCase().includes(cleanQuery) ?? false);
      })
      .slice(0, 10)
      .map<PersonalMentionMenuItem>((agent) => ({
        kind: "agent",
        key: `agent:${agent.id}`,
        label: agent.name,
        insertText: `@${agent.name} `,
        description: agent.description?.trim() || "专职助手 · 隔离会话直连",
        agent
      }));
    if (agents.length > 0) {
      groups.push({ key: "agent", title: "专职助手（@直呼）", items: agents });
    }

    const routes = (candidates.routes ?? [])
      .filter((route) => {
        if (!cleanQuery) return true;
        return route.name.toLowerCase().includes(cleanQuery)
          || route.aliases.some((alias) => alias.toLowerCase().includes(cleanQuery))
          || route.workspace.toLowerCase().includes(cleanQuery);
      })
      .slice(0, 8)
      .map<PersonalMentionMenuItem>((route) => ({
        kind: "route",
        key: `route:${route.id}`,
        label: route.name,
        insertText: `@${route.name} `,
        description: route.aliases.length > 0 ? `${route.aliases.join(" / ")} · ${route.workspace}` : route.workspace,
        route
      }));
    if (routes.length > 0) {
      groups.push({ key: "route", title: "项目路由", items: routes });
    }
  }

  const rules = (candidates.rules ?? [])
    .filter((rule) => rule.enabled !== false && rule.name.trim().length > 0)
    .filter((rule) => !ruleSubQuery || rule.name.toLowerCase().includes(ruleSubQuery))
    .slice(0, 8)
    .map<PersonalMentionMenuItem>((rule) => ({
      kind: "rule",
      key: `rule:${rule.id}`,
      label: `规则:${rule.name}`,
      insertText: `@规则:${rule.name} `,
      description: "立即触发该定时规则并回报主线",
      rule
    }));
  if (rules.length > 0) {
    groups.push({ key: "rule", title: "定时规则", items: rules });
  }

  return groups;
}
