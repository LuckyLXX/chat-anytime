import type { DelegationRole, ResourceScope, SessionRunStatus, SkillSummary, ThinkingLevel } from "./protocol.js";

/** 资源作用域显示名（设置页各处共用；原先在 App.tsx 内联，抽到此处避免复制）。 */
export const resourceScopeLabels: Record<ResourceScope, string> = {
  global: "全局",
  group: "当前分组",
  project: "当前项目",
  package: "Pi Package",
  bundled: "内置",
  temporary: "临时",
  unknown: "未知"
};

function normalizeWorkspaceKey(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

function workspaceFolderName(path: string): string {
  const cleaned = path.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

/**
 * Skill 作用域展示标签：项目级 Skill 若属于当前激活工作区（或未标 `workspacePath`）
 * 显示「当前项目」；若来自其它已知工作区则显示 `项目 · <目录名>`，避免跨项目展示时误导。
 */
export function skillScopeLabel(
  skill: Pick<SkillSummary, "scope" | "workspacePath" | "groupName">,
  activeWorkspace?: string,
  options?: { compactProject?: boolean }
): string {
  if (skill.scope === "group") {
    const groupName = skill.groupName?.trim();
    return groupName ? `分组 · ${groupName}` : resourceScopeLabels.group;
  }
  if (skill.scope !== "project") return resourceScopeLabels[skill.scope];
  const rawPath = skill.workspacePath?.trim();
  const fallback = options?.compactProject ? "项目" : resourceScopeLabels.project;
  if (!rawPath) return fallback;
  if (activeWorkspace?.trim() && normalizeWorkspaceKey(rawPath) === normalizeWorkspaceKey(activeWorkspace)) {
    return fallback;
  }
  const folder = workspaceFolderName(rawPath);
  return folder ? `项目 · ${folder}` : fallback;
}

export const delegationRoleLabels: Record<DelegationRole, string> = {
  explore: "探索",
  research: "研究",
  implement: "实施",
  review: "审查",
  custom: "自定义"
};

export const thinkingLevelLabels: Record<ThinkingLevel, string> = {
  off: "关闭",
  minimal: "最少",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最高"
};

export const sessionRunStatusLabels: Record<SessionRunStatus, string> = {
  running: "执行中",
  completed: "执行完成",
  failed: "执行失败",
  aborted: "已中止"
};

const toolLabels: Record<string, string> = {
  read: "读取文件",
  bash: "执行命令",
  powershell: "执行 PowerShell",
  edit: "编辑文件",
  write: "写入文件",
  grep: "搜索内容",
  find: "查找文件",
  ls: "列出目录",
  ask_question: "向用户提问",
  delegate_agent: "委派子代理",
  todo_write: "更新任务清单",
  calendar_todo: "日历待办",
  memory_write: "写入长期记忆",
  memory_read: "读取长期记忆",
  memory_list: "列出长期记忆",
  memory_search: "检索长期记忆",
  memory_delete: "删除长期记忆",
  recognize_images: "识别图片",
  browser_navigate: "浏览器导航",
  browser_snapshot: "浏览器页面快照",
  browser_click: "浏览器点击",
  browser_type: "浏览器输入",
  browser_press: "浏览器按键",
  browser_scroll: "浏览器滚动",
  browser_eval: "浏览器执行脚本",
  browser_screenshot: "浏览器截图",
  browser_wait: "浏览器等待",
  browser_get: "浏览器读取信息",
  browser_select: "浏览器下拉选择",
  browser_upload: "浏览器上传文件",
  browser_save_image: "浏览器保存图片",
  browser_screenshot_full: "浏览器整页截图",
  browser_tabs: "浏览器标签页",
  browser_handoff: "浏览器交给人操作",
  browser_jev_run: "Jev 快速浏览器执行",
  ssh_hosts: "SSH 主机列表",
  ssh_connect: "SSH 连接主机",
  ssh_exec: "SSH 执行命令",
  ssh_write: "SSH 写入输入",
  ssh_read: "SSH 读取输出",
  ssh_close: "SSH 断开连接",
  ssh_upload: "SSH 上传文件",
  ssh_download: "SSH 下载文件",
  ssh_batch: "SSH 批量执行",
  ssh_manage: "SSH 主机与指纹管理",
  computer_windows: "枚举桌面窗口",
  computer_inspect: "探测窗口控件",
  computer_screenshot: "窗口截图",
  computer_click: "桌面点击",
  computer_type: "桌面输入文本",
  computer_press: "桌面按键",
  computer_mouse: "桌面滚轮/悬停/拖拽",
  gallery_publish: "发布作品"
};

/**
 * 扩展消息（role=custom）的 callout 标题。钩子上下文（additionalContext 注入）带上
 * 规则名，便于用户对照是哪个钩子写进对话的；未知 customType 保持原样。
 */
export function extensionCalloutTitle(customType: string | undefined, details: unknown): string {
  if (customType === "pidesktop-hook-context") {
    const rule = (details as { rule?: unknown } | undefined)?.rule;
    return typeof rule === "string" && rule.trim() ? `钩子上下文 · ${rule.trim()}` : "钩子上下文";
  }
  if (customType === "pidesktop-team-message") {
    const sender = (details as { sender?: unknown } | undefined)?.sender;
    return typeof sender === "string" && sender.trim() ? `团队成员 · ${sender.trim()}` : "团队成员消息";
  }
  return customType || "扩展消息";
}

export function toolLabel(name: string): string {
  return toolLabels[name] ?? name;
}
