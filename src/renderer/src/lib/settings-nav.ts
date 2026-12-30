/**
 * 设置页导航单一事实源（分组 / 排序 / 图标键 / 简介 / 搜索关键词）。
 *
 * 左侧分栏导航、设置页内快速搜索、以及全局命令面板（`打开设置：…`）统一从这里读取，
 * 避免多处手工维护导致的顺序错乱或漏项。
 *
 * 信息架构瘦身（18 → 14 项）：
 * - `skill-store`、`intranet-store` 聚合进「技能中心」（`skills` 方案 B 四分段）
 * - `im`、`webhooks`、`remote` 聚合进「外部连接」（`connections` 状态卡墙 + 原地钻取）
 * - 所有旧路由键与关键词完整保留并自动映射到对应分段 / 子详情。
 */

export type SettingsTab =
  | "general"
  | "updates"
  | "models"
  | "agents"
  | "subagents"
  | "appearance"
  | "resources"
  | "skill-store"
  | "intranet-store"
  | "im"
  | "webhooks"
  | "remote"
  | "connections"
  | "hooks"
  | "usage"
  | "automation"
  | "mcp"
  | "skills"
  | "commands"
  | "personal";

export type VisibleSettingsTab = Exclude<
  SettingsTab,
  "resources" | "skill-store" | "intranet-store" | "im" | "webhooks" | "remote"
>;

export type SkillCenterSegment = "installed" | "health" | "public" | "intranet";
export type ConnectionDetailId = "im" | "webhooks" | "remote";

export type SettingsNavGroupId = "basics" | "ai" | "extensions" | "connections" | "automation";

export interface SettingsNavItem {
  tab: VisibleSettingsTab;
  groupId: SettingsNavGroupId;
  label: string;
  description: string;
  keywords: readonly string[];
}

export interface SettingsNavGroup {
  id: SettingsNavGroupId;
  label: string;
  items: readonly SettingsNavItem[];
}

export interface FilteredSettingsNavItem {
  item: SettingsNavItem;
  /** 当命中来自子关键词而非标题本身时，展示命中线索（例如搜「快捷键」提示「通用 · 快捷键」）。 */
  matchedKeyword?: string;
}

export interface FilteredSettingsNavGroup {
  id: SettingsNavGroupId;
  label: string;
  items: FilteredSettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: "basics",
    label: "基础",
    items: [
      {
        tab: "general",
        groupId: "basics",
        label: "通用",
        description: "默认模型与权限、默认工作区、能力总闸、快捷键与视觉兜底",
        keywords: [
          "通用", "默认模型", "思考等级", "访问模式", "权限", "默认工作区", "工作区",
          "能力总闸", "浏览器自动化", "ssh", "指纹", "密码", "电脑控制", "应用授权",
          "视觉识别", "图片兜底", "jev", "快速决策", "思考过程", "作品墙", "快捷键",
          "general", "shortcuts", "vision", "workspace"
        ]
      },
      {
        tab: "appearance",
        groupId: "basics",
        label: "外观",
        description: "主题配色、界面密度与圆角、透明度与自定义 CSS",
        keywords: [
          "外观", "主题", "浅色", "深色", "暗黑", "壁纸", "透明度", "毛玻璃",
          "自定义 css", "圆角", "密度", "对话阅读", "气泡", "appearance", "theme", "css"
        ]
      },
      {
        tab: "updates",
        groupId: "basics",
        label: "更新与环境",
        description: "内网自动更新（PkgStore）与离线运行环境扩展包（Git / Python / Node）",
        keywords: [
          "更新与环境", "自动更新", "检查更新", "升级", "版本", "运行环境", "扩展包",
          "git", "bash", "python", "node", "pkgstore", "runtime", "update"
        ]
      }
    ]
  },
  {
    id: "ai",
    label: "模型与智能体",
    items: [
      {
        tab: "models",
        groupId: "ai",
        label: "模型服务",
        description: "管理内置与自定义模型服务商、API 密钥与可用模型列表",
        keywords: [
          "模型服务", "模型", "服务商", "api key", "密钥", "上下文窗口",
          "provider", "openai", "anthropic", "claude", "gemini", "models"
        ]
      },
      {
        tab: "agents",
        groupId: "ai",
        label: "Agent 角色",
        description: "配置助手人设、系统提示词、默认模型、技能与工具权限",
        keywords: [
          "agent", "角色", "助手", "人设", "系统提示词", "头像", "气泡模式",
          "工具权限", "agents"
        ]
      },
      {
        tab: "subagents",
        groupId: "ai",
        label: "子智能体",
        description: "管理可委派的内置与自定义子智能体及 Codex CLI",
        keywords: [
          "子智能体", "子代理", "委派", "codex", "subagent", "subagents"
        ]
      },
      {
        tab: "personal",
        groupId: "ai",
        label: "个人总控",
        description: "配置个人 Bot 身份、记忆偏好、常驻通道、主动节律、@助手花名册与放行规则",
        keywords: [
          "个人总控", "总控", "bot 设置", "bot", "大管家", "项目路由", "派单", "主线会话",
          "审批回传", "主动节律", "早间简报", "待办提醒", "免打扰", "quiet hours",
          "放行规则", "开机自启", "多通道", "@助手", "personal"
        ]
      }
    ]
  },
  {
    id: "extensions",
    label: "工具与扩展",
    items: [
      {
        tab: "mcp",
        groupId: "extensions",
        label: "MCP Server",
        description: "配置外部 MCP 工具服务、OAuth 认证与工具暴露方式",
        keywords: [
          "mcp", "server", "工具服务", "oauth", "codemode", "脚本暴露"
        ]
      },
      {
        tab: "skills",
        groupId: "extensions",
        label: "技能中心",
        description: "管理已安装技能、调用统计与健康度、公开 SkillHub 与内网 LanSkills 商店",
        keywords: [
          "skill", "技能", "技能中心", "本地技能", "能力包", "skills",
          "健康度", "调用统计", "沉睡", "预览",
          "skill 商店", "商店", "skillhub", "市场", "安装技能", "公开商店", "skill-store",
          "内网 skill 商店", "内网商店", "内网", "lanskills", "企业", "私有商店", "intranet-store"
        ]
      },
      {
        tab: "commands",
        groupId: "extensions",
        label: "自定义命令",
        description: "管理全局与项目级斜杠命令模板",
        keywords: [
          "自定义命令", "命令", "斜杠命令", "slash", "模板", "commands"
        ]
      }
    ]
  },
  {
    id: "connections",
    label: "连接与远程",
    items: [
      {
        tab: "connections",
        groupId: "connections",
        label: "外部连接",
        description: "总览并配置消息通道（飞书/自定义 IM）、Webhook 审查网关与移动端 E2EE 远程",
        keywords: [
          "外部连接", "连接", "connections",
          "消息通道", "飞书", "feishu", "im", "机器人", "bot", "白名单", "自定义通道",
          "webhook", "webhooks", "gitee", "gitlab", "github", "代码审查", "review", "推送", "触发器", "内网仓库", "总控",
          "移动端远程", "移动端", "手机", "远程", "扫码", "配对", "局域网", "中继", "e2ee", "remote", "mobile"
        ]
      }
    ]
  },
  {
    id: "automation",
    label: "自动化与统计",
    items: [
      {
        tab: "automation",
        groupId: "automation",
        label: "自动化任务",
        description: "设置后台任务全局并发与默认超时，并直达任务工作台",
        keywords: [
          "自动化任务", "自动化", "定时任务", "cron", "排期", "并发", "超时", "任务工作台", "automation"
        ]
      },
      {
        tab: "hooks",
        groupId: "automation",
        label: "钩子",
        description: "配置工具调用与回合事件钩子及项目规则信任审批",
        keywords: [
          "钩子", "hook", "hooks", "事件", "拦截", "审批", "触发器"
        ]
      },
      {
        tab: "usage",
        groupId: "automation",
        label: "用量统计",
        description: "查看活跃热力图、按天、按模型与按会话的 Token 消耗",
        keywords: [
          "用量统计", "用量", "统计", "token", "费用", "成本", "热力图", "usage"
        ]
      }
    ]
  }
] as const;

export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);

export function normalizeSettingsTab(tab: SettingsTab): VisibleSettingsTab {
  if (tab === "resources") return "mcp";
  if (tab === "skill-store" || tab === "intranet-store") return "skills";
  if (tab === "im" || tab === "webhooks" || tab === "remote") return "connections";
  return tab;
}

export function resolveSkillCenterSegment(tab: SettingsTab): SkillCenterSegment | undefined {
  if (tab === "skill-store") return "public";
  if (tab === "intranet-store") return "intranet";
  return undefined;
}

export function resolveConnectionDetail(tab: SettingsTab): ConnectionDetailId | undefined {
  if (tab === "im" || tab === "webhooks" || tab === "remote") return tab;
  return undefined;
}

export function inferSkillSegmentFromQuery(rawQuery: string): SkillCenterSegment | undefined {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return undefined;
  if (["内网", "lanskills", "intranet", "私有商店", "企业"].some((kw) => q.includes(kw))) return "intranet";
  if (["skillhub", "公开商店", "商店", "市场", "skill-store"].some((kw) => q.includes(kw))) return "public";
  if (["健康度", "调用统计", "沉睡"].some((kw) => q.includes(kw))) return "health";
  return undefined;
}

export function inferConnectionDetailFromQuery(rawQuery: string): ConnectionDetailId | undefined {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return undefined;
  if (["webhook", "gitee", "gitlab", "github", "代码审查", "触发器", "内网仓库"].some((kw) => q.includes(kw))) return "webhooks";
  if (["手机", "移动", "扫码", "配对", "局域网", "中继", "e2ee", "remote", "mobile"].some((kw) => q.includes(kw))) return "remote";
  if (["飞书", "feishu", "消息通道", "im", "机器人", "bot", "自定义通道"].some((kw) => q.includes(kw))) return "im";
  return undefined;
}

export function resolveSettingsNavContext(tab: SettingsTab): { group: SettingsNavGroup; item: SettingsNavItem } {
  const normalized = normalizeSettingsTab(tab);
  for (const group of SETTINGS_NAV_GROUPS) {
    const found = group.items.find((item) => item.tab === normalized);
    if (found) return { group, item: found };
  }
  const fallbackGroup = SETTINGS_NAV_GROUPS[0]!;
  return { group: fallbackGroup, item: fallbackGroup.items[0]! };
}

export function filterSettingsNavGroups(rawQuery: string): FilteredSettingsNavGroup[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) {
    return SETTINGS_NAV_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      items: group.items.map((item) => ({ item }))
    }));
  }

  const result: FilteredSettingsNavGroup[] = [];
  for (const group of SETTINGS_NAV_GROUPS) {
    const groupLower = group.label.toLowerCase();
    const matchedItems: FilteredSettingsNavItem[] = [];

    for (const item of group.items) {
      const labelLower = item.label.toLowerCase();
      const descLower = item.description.toLowerCase();
      const tabLower = item.tab.toLowerCase();
      const searchable = [labelLower, groupLower, tabLower, descLower, ...item.keywords.map((kw) => kw.toLowerCase())];
      const allMatched = tokens.every((token) => searchable.some((entry) => entry.includes(token)));
      if (!allMatched) continue;

      const labelMatchedAll = tokens.every((token) => labelLower.includes(token));
      let matchedKeyword: string | undefined;
      if (!labelMatchedAll) {
        matchedKeyword = item.keywords.find((kw) => {
          const lower = kw.toLowerCase();
          return lower !== labelLower && tokens.some((token) => lower.includes(token));
        });
      }
      matchedItems.push({ item, ...(matchedKeyword ? { matchedKeyword } : {}) });
    }

    if (matchedItems.length > 0) {
      result.push({ id: group.id, label: group.label, items: matchedItems });
    }
  }
  return result;
}
