/**
 * 设置页导航单一事实源（分组 / 排序 / 图标键 / 简介 / 搜索关键词）。
 *
 * 左侧分栏导航、设置页内快速搜索、以及全局命令面板（`打开设置：…`）统一从这里读取，
 * 避免多处手工维护导致的顺序错乱或漏项。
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
  | "hooks"
  | "usage"
  | "automation"
  | "mcp"
  | "skills"
  | "commands"
  | "personal";

export type VisibleSettingsTab = Exclude<SettingsTab, "resources">;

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
          "能力总闸", "浏览器自动化", "ssh", "指纹", "密码", "电脑控制",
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
        description: "配置单一入口总控助手、项目路由与后台委派审批策略",
        keywords: [
          "个人总控", "总控", "项目路由", "派单", "主线会话", "审批回传", "personal"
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
        label: "Skill",
        description: "查看与启停内置、全局及当前项目的本地技能",
        keywords: [
          "skill", "技能", "本地技能", "能力包", "skills"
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
      },
      {
        tab: "skill-store",
        groupId: "extensions",
        label: "Skill 商店",
        description: "从公开 SkillHub 浏览、预览并安装扩展技能",
        keywords: [
          "skill 商店", "商店", "skillhub", "市场", "安装技能", "公开商店", "skill-store"
        ]
      },
      {
        tab: "intranet-store",
        groupId: "extensions",
        label: "内网 Skill 商店",
        description: "连接团队自建 LanSkills 服务并管理内网技能",
        keywords: [
          "内网 skill 商店", "内网商店", "内网", "lanskills", "企业", "私有商店", "intranet-store"
        ]
      }
    ]
  },
  {
    id: "connections",
    label: "连接与远程",
    items: [
      {
        tab: "im",
        groupId: "connections",
        label: "消息通道",
        description: "接入飞书长连接或自定义内网消息桥接通道",
        keywords: [
          "消息通道", "飞书", "feishu", "im", "机器人", "bot", "白名单", "自定义通道"
        ]
      },
      {
        tab: "webhooks",
        groupId: "connections",
        label: "Webhook 触发器",
        description: "接收内网 Gitee / GitHub / GitLab 等 Webhook 通知，交由个人总控分析并派发审查任务",
        keywords: [
          "webhook", "webhooks", "gitee", "gitlab", "github", "代码审查", "review", "推送", "触发器", "内网仓库", "总控"
        ]
      },
      {
        tab: "remote",
        groupId: "connections",
        label: "移动端远程",
        description: "配置手机端局域网或中继配对、端到端加密与设备管理",
        keywords: [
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
  return tab === "resources" ? "mcp" : tab;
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
