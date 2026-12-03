/**
 * Composer 斜杠菜单的 Skill 匹配与裸输入 `/skill:` 解析（纯函数，独立单测）。
 *
 * 解决两个高频问题：
 * 1. 带前缀/中英文混排的技能（如 `chatanytime-skill-creator` / `ChatAnyTime 技能创建器`、
 *    `pidesktop-theme-creator`、`draw.io 流程图与架构图`）过去只做 `name.startsWith`，
 *    敲 `/skill-creator`、`/theme`、`/流程图` 都搜不到；现在同时匹配 `name` 与 `slug`，
 *    按「前缀命中 (0) > 分词边界命中 (1) > 子串命中 (2)」排序。
 * 2. 裸输入 `/skill:ChatAnyTime 配置 帮我加 MCP` 过去按第一个空白切分，带空格技能名会
 *    被截断报错；现在按已发现技能列表做最长前缀匹配（同时认 `name` 与 `slug`）。
 */

export interface SlashSkillCandidate {
  name: string;
  slug?: string;
}

const SEGMENT_BOUNDARY = /[\s\-_.:/·]+/u;

function fieldMatchRank(field: string, needle: string): number | undefined {
  const lower = field.toLowerCase();
  if (!lower) return undefined;
  if (lower.startsWith(needle)) return 0;
  // 按连字符/空白/点等分段检查：`/skill-creator` 能以 rank 1 命中 `chatanytime-skill-creator`，
  // `/技能` 能以 rank 1 命中 `ChatAnyTime 技能创建器`。
  const segments = lower.split(SEGMENT_BOUNDARY).filter(Boolean);
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index]!.startsWith(needle)) return 1;
    // 连词分段（如 `skill-creator` 跨连字符匹配 `chatanytime-skill-creator` 的后缀段）
    const suffix = segments.slice(index).join("-");
    if (suffix.startsWith(needle)) return 1;
  }
  if (lower.includes(needle)) return 2;
  return undefined;
}

/**
 * 判定一个 Skill 是否命中当前斜杠查询 token（以 `/` 开头的小写字符串，如 `/skill`、`/skill:创建`、`/theme`）。
 * 返回匹配等级（越小越靠前）；不命中返回 undefined。
 */
export function matchSkillSlashQuery(
  skill: SlashSkillCandidate,
  slashToken: string,
  hasInvocations: boolean
): number | undefined {
  if (!slashToken.startsWith("/")) return undefined;
  const triggerByName = `/skill:${skill.name.toLowerCase()}`;
  const triggerBySlug = skill.slug ? `/skill:${skill.slug.toLowerCase()}` : undefined;
  // 完全匹配 `/skill:<name>` 或 `/skill:<slug>` 且未挂 chips 时收起菜单，Enter 直接发送。
  if (!hasInvocations && (slashToken === triggerByName || (triggerBySlug !== undefined && slashToken === triggerBySlug))) {
    return undefined;
  }
  // 1. 正在输入 `/skill:` 前缀（例如 `/s`、`/sk`、`/skill:`）：保留原有 `/skill:` 触发体验。
  if (slashToken === "/" || "/skill:".startsWith(slashToken)) {
    return 0;
  }
  // 2. 输入了 `/skill:<关键词>`：剥离 `/skill:` 前缀后按 name / slug 匹配。
  const needle = slashToken.startsWith("/skill:")
    ? slashToken.slice("/skill:".length)
    : slashToken.slice(1);
  if (!needle) return 0;

  const ranks: number[] = [];
  const nameRank = fieldMatchRank(skill.name, needle);
  if (nameRank !== undefined) ranks.push(nameRank);
  if (skill.slug) {
    const slugRank = fieldMatchRank(skill.slug, needle);
    if (slugRank !== undefined) ranks.push(slugRank);
  }
  if (ranks.length === 0) return undefined;
  return Math.min(...ranks);
}

/**
 * 解析裸输入 `/skill:<名字或slug> [要求]`：
 * 优先按已知技能表的 `name` 与 `slug` 做最长匹配（容忍带空格的技能名，如
 * `/skill:ChatAnyTime 配置 帮我加 MCP`），都未命中时回落到空白切分以便后端报「未找到 Skill」。
 */
export function parseRawSkillCommand(
  text: string,
  skills: readonly SlashSkillCandidate[]
): { name: string; instructions: string } | undefined {
  if (!/^\/skill:/iu.test(text)) return undefined;
  const rest = text.slice("/skill:".length);
  if (!rest.trim()) return undefined;

  // 把每个技能的 name 和 slug 都作为可匹配令牌，按长度降序排，防止短前缀抢跑。
  const entries: Array<{ token: string; canonicalName: string }> = [];
  for (const skill of skills) {
    if (skill.name) entries.push({ token: skill.name, canonicalName: skill.name });
    if (skill.slug && skill.slug !== skill.name) {
      entries.push({ token: skill.slug, canonicalName: skill.name });
    }
  }
  entries.sort((left, right) => right.token.length - left.token.length);

  const restLower = rest.toLowerCase();
  for (const entry of entries) {
    const tokenLower = entry.token.toLowerCase();
    if (!restLower.startsWith(tokenLower)) continue;
    const boundary = rest[entry.token.length];
    if (boundary === undefined || /\s/u.test(boundary)) {
      return {
        name: entry.canonicalName,
        instructions: rest.slice(entry.token.length).trim()
      };
    }
  }

  // 兜底：未命中已知技能（可能拼错名或尚未重载），沿用空白切分让后端返回明确的「未找到 Skill」报错。
  const fallback = /^([^\s]+)(?:\s+([\s\S]*))?$/u.exec(rest);
  if (!fallback?.[1]) return undefined;
  return { name: fallback[1], instructions: fallback[2]?.trim() ?? "" };
}
