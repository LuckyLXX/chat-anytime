import { normalizePersonalSettings } from "../../shared/personal";
import type {
  AgentProfile,
  BrowserElementPick,
  BrowserTextSelection,
  BrowserPendingDownload,
  BrowserPreviewCommand,
  BrowserPreviewState,
  BrowserTabsEvent,
  ChatMessage,
  ContextUsage,
  DesktopApi,
  DesktopBootstrap,
  DesktopSettings,
  GalleryApp,
  GalleryServiceProbe,
  PermissionDecision,
  RecentWorkspace,
  RuntimeCommand,
  RuntimeMessage,
  RuntimeSnapshot,
  ResourceCatalog,
  CommandSummary,
  AutomationRunRecord,
  AutomationTask,
  TerminalCommand,
  TerminalEventData,
  ToolExecution,
  SshCommand,
  SshCommandResult,
  SshEventData,
  SshRevealEvent,
  UsageStats
} from "../../shared/protocol";
import { normalizeGalleryApp, resolveGalleryPublish, sortGalleryApps, upsertGalleryApp } from "../../shared/gallery";
import type { GalleryDataClearResult, GalleryDataResult, GalleryServiceRecord, GalleryServiceStartRequest, GalleryServiceStartResult } from "../../shared/gallery";
import type { SkillStoreResult } from "../../shared/skill-store";
import type { ThemeImportOutcome } from "../../shared/theme-assets";

const listeners = new Set<(message: RuntimeMessage) => void>();
/** 演示用作品清单（内存模拟；真实运行时在 agentDir 落盘）。默认给两个示例，
 *  让作品墙与顶栏下拉在 demo 里一开始就有内容可看。 */
const demoWorkspace = "D:\\Projects\\chat-anytime-demo";
/**
 * 演示环境的封面：真实环境由主进程离屏截图/生成占位图，浏览器演示没有文件系统，
 * 用一张内置 SVG 让卡片能展示封面效果（否则全是类型图标，看不出改动）。
 */
const DEMO_GALLERY_COVER = "demo-gallery-cover.svg";
const demoGalleryCoverDataUrl = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#1e2a6b"/><rect x="48" y="56" width="120" height="34" rx="17" fill="#8ea2ff33"/><text x="70" y="79" fill="#c7d2fe" font-size="17" font-family="sans-serif">网页</text><text x="48" y="196" fill="#eef2ff" font-size="44" font-family="sans-serif">作品封面</text><text x="48" y="256" fill="#8ea2ff" font-size="20" font-family="sans-serif">PiDesktop Gallery</text></svg>')}`;
let demoGalleryApps: GalleryApp[] = [
  { id: "gallery-demo-1", title: "收纳整理 App 原型", kind: "file", workspace: demoWorkspace, entry: "designs/exports/收纳整理App原型.html", description: "三屏原型：首页 / 分类 / 详情", thumb: DEMO_GALLERY_COVER, coverSource: "generated" as const, createdAt: Date.now() - 86_400_000, updatedAt: Date.now() - 3_600_000, lastRunAt: Date.now() - 600_000 },
  { id: "gallery-demo-2", title: "记账小工具", kind: "server", workspace: demoWorkspace, entry: "apps/ledger", command: "npm run dev", url: "http://localhost:5173", description: "本地记账 + 月度统计", thumb: DEMO_GALLERY_COVER, coverSource: "generated" as const, createdAt: Date.now() - 172_800_000, updatedAt: Date.now() - 7_200_000 }
];
const browserPreviewListeners = new Set<(state: BrowserPreviewState) => void>();
const terminalListeners = new Map<string, Set<(event: TerminalEventData) => void>>();
const sshDataListeners = new Map<string, Set<(event: SshEventData) => void>>();
const sshRevealListeners = new Set<(event: SshRevealEvent) => void>();
/** 主机/分组清单失效信号（demo 里没有真实写入源，只为满足 API 形状）。 */
const sshHostsChangedListeners = new Set<() => void>();
let browserPreviewState: BrowserPreviewState = { attached: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false };
/** 演示环境下的人工下载配置与卡片（真实落盘与系统对话框只在 Electron 里）。 */
let demoDownloadPrefs: { dir: string; ask: boolean } = { dir: "C:\\Users\\demo\\Downloads", ask: true };
let demoSampleDownloadShown = false;

function demoSampleDownload(): BrowserPendingDownload {
  return {
    id: "demo-download-1",
    filename: "产品图-封面.png",
    url: "https://example.com/cover.png",
    source: "example.com",
    directory: demoDownloadPrefs.dir,
    filePath: `${demoDownloadPrefs.dir}\\产品图-封面.png`,
    totalBytes: 2_411_724,
    downloaded: false,
    deadlineAt: Date.now() + 60_000
  };
}
/** 演示端的按标签元信息（tab-meta）：作品「运行」的一次性导航目标存在这里。 */
const demoTabMeta = new Map<string, { initialUrl?: string; galleryId?: string }>();
/**
 * 演示环境的后台服务看板数据：真进程起不了（浏览器里没有主进程），但看板的形状、
 * 停止/重启的交互要能在 demo 里看清，所以在内存里模拟一份（与 galleryApps 同口径）。
 * 预置一条「运行中」的记录，否则 demo 首屏看不到看板长什么样。
 */
let demoGalleryServices: GalleryServiceRecord[] = [
  {
    id: "demo-svc-1",
    appId: "gallery-demo-2",
    title: "记账小工具",
    command: "npm run dev",
    cwd: `${demoWorkspace}/apps/ledger`,
    url: "http://localhost:5173",
    pid: 12_345,
    status: "running",
    ready: true,
    startedAt: Date.now() - 95_000,
    note: "演示环境：模拟运行（不会真的起进程）",
    log: "> ledger@0.1.0 dev\n> vite\n\n  VITE v7.3.6  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n"
  }
];

// 64x64 渐变 PNG（浏览器演示模式下的图片预览样例）。
const demoPngData = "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";

// 演示用上下文占用：压缩后置 null（待下一次回复重新估算），与真实运行时语义一致。
// 缓存命中率同样模拟：新会话未发过请求时为 null，第一轮回复后出现。
const DEMO_CONTEXT_WINDOW = 200_000;
let demoContextTokens: number | null = 41_300;
let demoCacheHitRate: number | null = 88.4;

function demoContextUsage(): ContextUsage {
  return {
    tokens: demoContextTokens,
    contextWindow: DEMO_CONTEXT_WINDOW,
    percent: demoContextTokens == null ? null : (demoContextTokens / DEMO_CONTEXT_WINDOW) * 100,
    cacheHitRate: demoCacheHitRate
  };
}

/** 模拟一次回合后的上下文增长：估算 prompt + 回复的 chars/4 token。 */
function growDemoContext(...texts: string[]): void {
  const estimated = texts.reduce((sum, text) => sum + Math.round(text.length / 4), 0);
  demoContextTokens = Math.max(120, (demoContextTokens ?? 0) + estimated + 480);
  // 首轮请求没有可命中缓存（60），多轮后命中前文缓存，命中率小幅爬升。
  if (demoCacheHitRate == null) demoCacheHitRate = 60;
  else if (demoContextTokens > 20_000) demoCacheHitRate = Math.min(97.6, demoCacheHitRate + 3.2);
}

/** 切到新会话：tokens 归零/置 null 时，命中率同步清空（还没发过请求）。 */
function resetDemoContext(tokens: number | null): void {
  demoContextTokens = tokens;
  demoCacheHitRate = tokens == null || tokens === 0 ? null : 85;
}

/** 本地 YYYY-MM-DD 平移（演示统计样例的日期生成）。 */
function demoDateShift(daysAgo: number): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 演示用量统计：三天样例（今天/昨天/三天前），agentId 缺省聚合全部。 */
function demoUsageStats(agentId?: string): UsageStats {
  const days = [
    { date: demoDateShift(2), requests: 14, input: 41_000, output: 6_200, cacheRead: 210_000, cacheWrite: 18_000, cost: 0 },
    { date: demoDateShift(1), requests: 27, input: 66_500, output: 12_800, cacheRead: 380_000, cacheWrite: 26_500, cost: 0 },
    { date: demoDateShift(0), requests: 9, input: 24_000, output: 3_900, cacheRead: 150_000, cacheWrite: 12_000, cost: 0 }
  ];
  const filter = agentId && agentId !== "default" ? 0.4 : 1;
  const scale = (day: (typeof days)[number]) => ({
    ...day,
    requests: Math.max(1, Math.round(day.requests * filter)),
    input: Math.round(day.input * filter),
    output: Math.round(day.output * filter),
    cacheRead: Math.round(day.cacheRead * filter),
    cacheWrite: Math.round(day.cacheWrite * filter)
  });
  const scaledDays = days.map(scale);
  const total = scaledDays.reduce((acc, day) => ({
    requests: acc.requests + day.requests,
    input: acc.input + day.input,
    output: acc.output + day.output,
    cacheRead: acc.cacheRead + day.cacheRead,
    cacheWrite: acc.cacheWrite + day.cacheWrite,
    cost: acc.cost + day.cost
  }), { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  const promptTokens = total.input + total.cacheRead + total.cacheWrite;
  const agentIdFor = agentId || "default";
  return {
    generatedAt: Date.now(),
    scannedFiles: 6,
    scanMs: 180,
    total: { ...total, cacheHitRate: promptTokens > 0 ? (total.cacheRead / promptTokens) * 100 : null, firstAt: Date.now() - 3 * 86_400_000, lastAt: Date.now() - 600_000 },
    byDay: scaledDays,
    byModel: [
      { model: "deepseek-v4-flash", provider: "chatanytime-openai-compatible", requests: Math.round(total.requests * 0.7), input: Math.round(total.input * 0.7), output: Math.round(total.output * 0.7), cacheRead: Math.round(total.cacheRead * 0.7), cacheWrite: Math.round(total.cacheWrite * 0.7), cost: 0, lastAt: Date.now() - 600_000 },
      { model: "claude-sonnet-4-5", provider: "chatanytime-openai-compatible", requests: total.requests - Math.round(total.requests * 0.7), input: total.input - Math.round(total.input * 0.7), output: total.output - Math.round(total.output * 0.7), cacheRead: total.cacheRead - Math.round(total.cacheRead * 0.7), cacheWrite: total.cacheWrite - Math.round(total.cacheWrite * 0.7), cost: 0, lastAt: Date.now() - 3_600_000 }
    ],
    byAgent: [{ agentId: agentIdFor, ...total }],
    bySession: [
      { agentId: agentIdFor, sessionPath: "~/demo/sessions/demo-1.jsonl", title: "用量统计面板功能实现", requests: Math.round(total.requests * 0.5), input: Math.round(total.input * 0.5), output: Math.round(total.output * 0.5), cacheRead: Math.round(total.cacheRead * 0.5), cacheWrite: Math.round(total.cacheWrite * 0.5), cost: 0, lastAt: Date.now() - 600_000 },
      { agentId: agentIdFor, sessionPath: "~/demo/sessions/demo-2.jsonl", title: "修复分屏关闭竞态问题", requests: Math.round(total.requests * 0.3), input: Math.round(total.input * 0.3), output: Math.round(total.output * 0.3), cacheRead: Math.round(total.cacheRead * 0.3), cacheWrite: Math.round(total.cacheWrite * 0.3), cost: 0, lastAt: Date.now() - 7_200_000 }
    ]
  };
}

const demoDefaultAgent: AgentProfile = {
  id: "default",
  name: "默认助手",
  description: "",
  systemPrompt: "",
  divMode: "auto",
  defaultThinkingLevel: "medium",
  tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
};

/** 第二个演示角色：自动化运行记录的跨角色回看（「切换角色查看」）演示用。 */
const demoSecondaryAgent: AgentProfile = {
  id: "heiyuhe",
  name: "黑鱼河",
  description: "项目维护者：负责更新迭代。",
  systemPrompt: "",
  divMode: "auto",
  defaultThinkingLevel: "medium",
  tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
};

const demoSettings: DesktopSettings = {
  version: 2,
  workspace: "D:\\Projects\\chat-anytime-demo",
  lastWorkspace: "D:\\Projects\\chat-anytime-demo",
  defaultWorkspace: "D:\\Projects\\chat-anytime-demo",
  model: { provider: "anthropic", id: "claude-sonnet-4-6" },
  thinkingLevel: "medium",
  accessMode: "ask",
  providers: [],
  agents: [demoDefaultAgent, demoSecondaryAgent],
  currentAgentId: "default",
  appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true }
};

/** 演示用定时任务（与运行记录 taskId 对齐，详情展开可现查 prompt）。 */
const DEMO_AUTOMATION_TASKS: AutomationTask[] = [
  { id: "demo-task-1", name: "每日新闻日报", schedule: { kind: "cron", cron: "0 9 * * *" }, prompt: "每天早上汇总 AI 行业新闻：产品发布、融资与开源动态，输出十条要点。", agentId: "heiyuhe", workspace: demoWorkspace, accessMode: "full", enabled: true, createdAt: Date.now() - 30 * 86_400_000 },
  { id: "demo-task-2", name: "项目巡检", schedule: { kind: "cron", cron: "0 8 * * 1-5" }, prompt: "巡检当前工作区：检查未提交改动、构建状态与遗留 TODO，输出巡检报告。", agentId: "default", workspace: demoWorkspace, accessMode: "full", enabled: true, createdAt: Date.now() - 20 * 86_400_000, lastRun: { sessionId: "demo-automation-1", startedAt: Date.now() - 45 * 60_000, status: "ok", preview: "仓库状态正常：本地零未提交改动，构建通过。" } },
  { id: "demo-task-3", name: "每小时温度记录", schedule: { kind: "cron", cron: "0 * * * *" }, prompt: "每小时记录主要城市温度写入 temperature.log。", agentId: "heiyuhe", workspace: demoWorkspace, accessMode: "full", enabled: false, createdAt: Date.now() - 10 * 86_400_000 },
  { id: "demo-task-4", name: "5 分钟后检查后台任务", schedule: { kind: "after", afterSeconds: 300, scheduledAt: Date.now() + 5 * 60_000 }, prompt: "检查刚才启动的后台分析任务是否完成：查看进程、日志和产物；完成就汇报结果，未完成说明进度与预计时间。", agentId: "default", sessionId: "demo-session-ghidra", sessionTitle: "Ghidra 分析任务", accessMode: "full", enabled: true, createdAt: Date.now() - 60_000 }
];

/** 演示用运行历史（含待验收交付文件、已归档与异常记录，完整展示四列看板验收与打回闭环）。 */
const DEMO_AUTOMATION_RUNS: AutomationRunRecord[] = (() => {
  const hour = 3_600_000;
  const now = Date.now();
  return [
    {
      id: "demo-run-1",
      taskId: "demo-task-2",
      taskName: "项目巡检与构建校验",
      agentId: "default",
      agentName: "默认助手",
      sessionId: "demo-automation-1",
      startedAt: now - 45 * 60_000,
      durationMs: 42_000,
      status: "ok",
      trigger: "dispatch",
      workspace: demoWorkspace,
      modelId: "claude-sonnet-4-6",
      teamMode: true,
      reviewState: "pending",
      changedFiles: [
        { path: "src/renderer/src/AutomationCenter.tsx", status: "modified", added: 164, removed: 92 },
        { path: "src/main/automation-deliverables.ts", status: "added", added: 118, removed: 0 }
      ],
      preview: "仓库状态已巡检并修复 2 处构建告警：TypeScript 双项目检查零错误，196 项核心回归测试全部通过，可验收归档。"
    },
    {
      id: "demo-run-2",
      taskId: "demo-task-1",
      taskName: "每日新闻日报",
      agentId: "heiyuhe",
      agentName: "黑鱼河",
      sessionId: "demo-automation-2",
      startedAt: now - 2 * hour,
      durationMs: 92_000,
      status: "ok",
      trigger: "cron",
      workspace: demoWorkspace,
      modelId: "claude-sonnet-4-6",
      reviewState: "pending",
      changedFiles: [
        { path: "reports/daily-ai-digest.md", status: "added", added: 86, removed: 0 }
      ],
      preview: "今日要点已落盘至 reports/daily-ai-digest.md：① AI 编码赛道融资再创新高；② 前端工程化工具链持续整合；③ 开源社区周报发布。"
    },
    {
      id: "demo-run-3",
      taskId: "demo-task-1",
      taskName: "每日新闻日报",
      agentId: "heiyuhe",
      agentName: "黑鱼河",
      sessionId: "demo-automation-3",
      startedAt: now - 3 * hour,
      durationMs: 28_000,
      status: "error",
      trigger: "cron",
      workspace: demoWorkspace,
      reviewState: "pending",
      error: "API 超时：上游服务 504，请重跑或打回调整检索源。"
    },
    {
      id: "demo-run-5",
      taskId: "demo-task-2",
      taskName: "项目巡检",
      agentId: "heiyuhe",
      agentName: "黑鱼河",
      sessionId: "demo-automation-5",
      startedAt: now - 4 * hour,
      durationMs: 41_000,
      status: "aborted",
      trigger: "manual",
      workspace: demoWorkspace,
      modelId: "claude-sonnet-4-6",
      reviewState: "approved",
      reviewedAt: now - 3 * hour,
      error: "用户在任务面板手动终止了这条命令（会话未中止）"
    },
    // skipped：本轮本该运行但被跳过（应用未运行/被暂停/队列跳过）——没有会话，中性态。
    { id: "demo-run-6", taskId: "demo-task-3", taskName: "每小时温度记录", agentId: "heiyuhe", agentName: "黑鱼河", startedAt: now - 5 * hour, durationMs: 0, status: "skipped", trigger: "cron", workspace: demoWorkspace, reviewState: "approved", skipReason: "应用未在计划时间运行（今日已错过该时间点）" },
    { id: "demo-run-4", taskId: "demo-task-3", taskName: "每小时温度记录", agentId: "heiyuhe", agentName: "黑鱼河", sessionId: "demo-automation-4", startedAt: now - 27 * hour, durationMs: 115_000, status: "ok", trigger: "cron", workspace: demoWorkspace, modelId: "claude-sonnet-4-6", reviewState: "approved", reviewedAt: now - 26 * hour, preview: "温度记录完成：上海 31°C、北京 26°C、东京 28°C，已写入 temperature.log。" }
  ];
})();

const demoSnapshot: RuntimeSnapshot = {
  workspace: "D:\\Projects\\chat-anytime-demo",
  gitBranch: "main",
  agentId: "default",
  agentName: "默认助手",
  sessionId: "demo-session",
  model: { provider: "anthropic", id: "claude-sonnet-4-6" },
  thinkingLevel: "medium",
  busy: false,
  status: "就绪",
  contextUsage: demoContextUsage(),
  planMode: false,
  computerMode: false,
  queuedMessages: [],
  backgroundProcesses: [],
  recentWorkspaces: [
    { path: "D:\\Projects\\chat-anytime-demo", openedAt: Date.now() },
    { path: "D:\\Projects\\PiDesktop", openedAt: Date.now() - 43_200_000 },
    { path: "D:\\Projects\\空白工作区", openedAt: Date.now() - 86_400_000 }
  ],
  sessions: [
    { id: "demo-session", path: "demo-session.jsonl", workspace: "D:\\Projects\\chat-anytime-demo", agentId: "default", title: "梳理项目架构", modifiedAt: Date.now(), messageCount: 4, runStatus: "completed" },
    // 「已完成」分区（2026-11-13）：带 completedAt 的会话会出现在侧栏顶部（跨工作区），
    // 激活会话自己除外。三条结局各一个，用来核对绿/红/灰状态点。
    { id: "older-session", path: "older-session.jsonl", workspace: "D:\\Projects\\chat-anytime-demo", agentId: "default", title: "检查渲染流程", modifiedAt: Date.now() - 86_400_000, messageCount: 7, runStatus: "failed", completedAt: Date.now() - 86_400_000, completedOutcome: "failed" },
    // 同一工作区的第二个助手：验证跨助手徽标、搜索与分屏（不额外占用工作区分组）。
    // 它此刻正在跑：演示「运行中」分区，同时也验证 running 不会重复进「已完成」。
    { id: "heiyuhe-session", path: "heiyuhe-session.jsonl", workspace: "D:\\Projects\\chat-anytime-demo", agentId: "heiyuhe", title: "整理发布清单", modifiedAt: Date.now() - 3_600_000, messageCount: 5, runStatus: "running" },
    { id: "aborted-session", path: "aborted-session.jsonl", workspace: "D:\\Projects\\PiDesktop", agentId: "default", title: "中止的排查任务", modifiedAt: Date.now() - 1_800_000, messageCount: 5, runStatus: "aborted", completedAt: Date.now() - 1_800_000, completedOutcome: "aborted" },
    { id: "other-session", path: "other-session.jsonl", workspace: "D:\\Projects\\PiDesktop", agentId: "default", title: "检查桌面端", modifiedAt: Date.now() - 7_200_000, messageCount: 3, completedAt: Date.now() - 7_200_000, completedOutcome: "completed" }
  ],
  messages: [
    {
      id: "demo-user",
      role: "user",
      timestamp: Date.now() - 18_000,
      blocks: [{ type: "text", text: "检查这个项目并总结运行时架构，再补充一张简图。" }]
    },
    {
      id: "demo-assistant",
      role: "assistant",
      timestamp: Date.now() - 12_000,
      blocks: [
        { type: "thinking", text: "我会先检查项目结构、运行时入口和桌面端边界，再整理结论。" },
        { type: "tool-call", id: "tool-read", name: "read", arguments: { path: "package.json" } },
        { type: "tool-call", id: "tool-edit", name: "edit", arguments: { path: "src/runtime.ts" } },
        { type: "tool-call", id: "tool-image", name: "bash", arguments: { command: "python ~/.agents/skills/rolldek-image/rolldek_image.py generate 架构简图 -o demo.png" } },
        // 委派节点：demo 一直只在 executions 里有 tool-delegate、消息里没有对应的 tool-call
        // 块，所以「委派卡片」（含本次生效思考等级）在演示环境从未渲染出来过（2026-10-09 补）。
        { type: "tool-call", id: "tool-delegate", name: "delegate_agent", arguments: { goal: "审查本次改动并整理风险清单", subagent: "code-reviewer" } },
        {
          type: "text",
          text: `第一版包含三个清晰的进程边界：

- **Electron 主进程**负责窗口与原生对话框。
- **CA 运行时**负责 Agent 会话、工具与权限。
- **React 渲染进程**接收稳定的应用协议。

事件链路保持精简：$E_{ui} = f(E_{pi})$。

\`\`\`mermaid
flowchart LR
  UI[React 界面] --> IPC[类型化 IPC]
  IPC --> Runtime[CA 运行时]
  Runtime --> Tools[项目工具]
  Runtime --> Models[模型服务]
\`\`\`

渲染进程还能直接打开完整产物，不需要向 CA 的系统提示词添加渲染说明。

\`\`\`html
<!doctype html>
<html>
  <body style="font-family:system-ui;margin:32px;color:#202321">
    <h1>运行状态</h1>
    <p>三个应用层已经连接。</p>
    <progress value="82" max="100" style="width:100%"></progress>
  </body>
</html>
\`\`\`

<assistant_html>
<div class="ai-card">
  <h3>渲染摘要</h3>
  <p>Markdown、数学公式、图表和受限 HTML 片段可以在同一条回复里共存。</p>
  <table>
    <thead><tr><th>内容</th><th>状态</th></tr></thead>
    <tbody><tr><td>主题变量</td><td>实时</td></tr><tr><td>HTML 产物</td><td>沙箱</td></tr></tbody>
  </table>
  <details><summary>查看渲染边界</summary><p>完整 HTML 文档只进入沙箱预览，卡片片段经过清洗后展示。</p></details>
</div>
</assistant_html>`
        }
      ]
    },
    // 用户中止样例：真实运行时由 Pi 的 stopReason=aborted 消息归一化而来
    // （已生成内容保留 + aborted 标记，不再透出 SDK 的英文中止原文）。
    {
      id: "demo-abort-user",
      role: "user",
      timestamp: Date.now() - 3_000,
      blocks: [{ type: "text", text: "再补一版流程对比图。" }]
    },
    {
      id: "demo-abort-assistant",
      role: "assistant",
      timestamp: Date.now() - 2_000,
      aborted: true,
      blocks: [{ type: "text", text: "好的，我先看一下现有画布的节点结构……" }]
    }
  ],
  executions: [
    {
      id: "tool-read",
      name: "read",
      args: { path: "package.json" },
      status: "completed",
      startedAt: Date.now() - 16_000,
      completedAt: Date.now() - 15_900,
      output: "已读取 package.json 的 58 行内容"
    },
    {
      id: "tool-edit",
      name: "edit",
      args: { path: "src/runtime.ts", oldText: "status = idle", newText: "status = ready" },
      status: "completed",
      startedAt: Date.now() - 14_000,
      completedAt: Date.now() - 13_400,
      output: "已更新 src/runtime.ts",
      patch: "--- a/src/runtime.ts\n+++ b/src/runtime.ts\n@@ -12,3 +12,3 @@\n-status = idle\n+status = ready\n",
      changedFile: { relativePath: "src/runtime.ts" }
    },
    {
      id: "tool-bash",
      name: "bash",
      args: { command: "npm run build" },
      status: "completed",
      startedAt: Date.now() - 13_000,
      completedAt: Date.now() - 10_800,
      output: "TypeScript 检查通过\nElectron 渲染进程构建成功"
    },
    {
      id: "tool-image",
      name: "bash",
      args: { command: "python ~/.agents/skills/rolldek-image/rolldek_image.py generate 架构简图 -o demo.png" },
      status: "completed",
      startedAt: Date.now() - 10_000,
      completedAt: Date.now() - 9_200,
      output: "demo.png",
      changedFiles: [{ relativePath: "demo.png" }]
    },
    {
      id: "tool-delegate",
      name: "delegate_agent",
      args: { goal: "审查本次改动并整理风险清单", role: "review", subagent: "code-reviewer" },
      status: "completed",
      startedAt: Date.now() - 9_000,
      completedAt: Date.now() - 3_400,
      output: "审查完成：共 3 处风险，其中 1 处 P1。\n\n**风险清单**\n1. tool_execution_update 未处理 delegation 字段（P2）\n2. sessionDirectories 未排除 delegations 子目录（P2）\n3. runChildToCompletion 的 onUpdate 参数被忽略（P1）\n\n建议修复优先级：P1 > P2。",
      delegation: {
        childSessionId: "demo-child-1",
        childSessionFile: "C:/demo-agent/chatanytime-sessions/default/delegations/demo-child-1.jsonl",
        subagentName: "Code Reviewer",
        subagentColor: "amber",
        thinkingLevel: "high",
        role: "review",
        model: { provider: "anthropic", id: "claude-4-sonnet" },
        steps: [
          { toolCallId: "demo-t1", tool: "read", label: "读取文件：src/main/subagent.ts", status: "completed", startedAt: Date.now() - 8_800, completedAt: Date.now() - 8_600 },
          { toolCallId: "demo-t2", tool: "grep", label: "搜索内容：DelegationTracker", status: "completed", startedAt: Date.now() - 8_500, completedAt: Date.now() - 8_100 },
          { toolCallId: "demo-t3", tool: "read", label: "读取文件：src/main/pi-runtime.ts", status: "completed", startedAt: Date.now() - 8_000, completedAt: Date.now() - 7_600 },
          { toolCallId: "demo-t4", tool: "bash", label: "执行命令 npx vitest run", status: "completed", startedAt: Date.now() - 7_400, completedAt: Date.now() - 6_900 },
          { toolCallId: "demo-t5", tool: "write", label: "写入文件：docs/审查报告.md", status: "completed", startedAt: Date.now() - 6_600, completedAt: Date.now() - 6_100 }
        ]
      }
    }
  ]
};

const demoResources: ResourceCatalog = {
  // 技能刻意给到 8 个以上：角色页的 Skill 搜索框在 >8 时才渲染，只放 2–3 个的话
  // demo（渲染端唯一目视验证途径）永远跑不到这条分支，真机上 22 个 Skill 才暴露。
  skills: [
    { id: "skill:computer-use", name: "电脑控制", description: "操作桌面上的其他应用窗口：枚举、截图、点击、输入。", source: "随应用分发", scope: "bundled", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:code-review", name: "code-review", description: "审查代码变更并整理风险与建议。", source: "用户资源", scope: "global", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:project-notes", name: "project-notes", description: "整理项目文档和工作记录。", source: "当前项目", scope: "project", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:web-tasks", name: "网页任务", description: "用内置浏览器完成登录、填表、下载与页面生图。", source: "随应用分发", scope: "bundled", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:automation", name: "自动化任务", description: "把定时需求转成 cron 调度 + 提示词的自动化任务。", source: "随应用分发", scope: "bundled", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:archify", name: "archify", description: "生成架构图、流程图、时序图等可探索的独立 HTML。", source: "共享目录", scope: "global", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:md-to-pdf", name: "md-to-pdf", description: "把 Markdown 转成中文友好的 PDF。", source: "共享目录", scope: "global", defaultEnabled: false, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:rolldek-image", name: "rolldek-image", description: "通过中转站生成与编辑图片。", source: "共享目录", scope: "global", defaultEnabled: false, enabled: true, toggleable: true, disableModelInvocation: false },
    { id: "skill:find-skills", name: "find-skills", description: "发现并安装可用的 Agent 技能。", source: "共享目录", scope: "global", defaultEnabled: false, enabled: true, toggleable: true, disableModelInvocation: false }
  ],
  commands: [
    { name: "commit", description: "按规范为当前改动生成提交信息", scope: "global", filePath: "~/.pi/agent/pidesktop-commands/commit.md", template: "读取暂存区改动，按 type(scope): 中文描述 规范生成提交：$ARGUMENTS" },
    { name: "review", description: "审查指定文件的改动（$ARGUMENTS 传入路径）", scope: "project", filePath: "./.pidesktop-commands/review.md", template: "审查以下文件的改动并指出风险：$ARGUMENTS" }
  ],
  mcpServers: [
    {
      name: "docs", scope: "project", transport: "stdio", command: "npx", args: ["-y", "docs-mcp"], env: { DOCS_TOKEN: "demo-token" }, status: "connected", toolCount: 8, resourceCount: 2, disabled: false,
      tools: [
        { name: "search", fullName: "mcp__docs__search", active: true },
        { name: "fetch", fullName: "mcp__docs__fetch", active: true },
        { name: "list_pages", fullName: "mcp__docs__list_pages", active: true },
        { name: "get_page", fullName: "mcp__docs__get_page", active: false, exposure: "direct" },
        { name: "search_examples", fullName: "mcp__docs__search_examples", active: true },
        { name: "list_spaces", fullName: "mcp__docs__list_spaces", active: true },
        { name: "export_markdown", fullName: "mcp__docs__export_markdown", active: false, exposure: "codemode" },
        { name: "raw_diff", fullName: "mcp__docs__raw_diff", active: false, exposure: "hidden" }
      ]
    },
    { name: "browser", scope: "global", transport: "http", url: "https://mcp.example.com/mcp", auth: "none", headers: { "X-API-Key": "demo-key" }, status: "disabled", toolCount: 0, disabled: true },
    { name: "figma", scope: "global", transport: "http", url: "https://mcp.figma.com/mcp", auth: "oauth", status: "needs-auth", authState: "idle", toolCount: 0, disabled: false }
  ],
  todos: [],
  memory: [],
  subagents: [
    { id: "code-reviewer", name: "code-reviewer", description: "独立审查已经完成的代码改动，列出有证据的问题与建议。", color: "amber", thinkingLevel: "high", systemPrompt: "你是独立代码审查者。", tools: { read: true, bash: true, powershell: false, edit: false, write: false, grep: true, find: true, ls: true }, scope: "bundled", builtin: true, injectAgentsMd: true },
    { id: "explorer", name: "explorer", description: "深入理解现有项目：跨模块调用链、数据流转与修改影响范围。", color: "blue", systemPrompt: "你是项目探索者。", tools: { read: true, bash: true, powershell: false, edit: false, write: false, grep: true, find: true, ls: true }, scope: "bundled", builtin: true, model: { provider: "anthropic", id: "claude-sonnet-4-6" } },
    { id: "general-purpose", name: "general-purpose", description: "没有专用子智能体适配、但任务仍可独立完成时使用。", color: "violet", systemPrompt: "你是通用子代理。", tools: "inherit", scope: "bundled", builtin: true, browserTools: true },
    { id: "subagent-demo", name: "my-helper", description: "用户自建示例：按项目约定生成变更日志。", color: "emerald", systemPrompt: "你负责生成变更日志。", tools: "inherit", scope: "global" }
  ],
  hooks: [
    { name: "跑完通知", event: "agent_end", actionKind: "notify", action: { kind: "notify" }, actionPreview: "桌面通知", blocking: false, scope: "global", enabled: true },
    { name: "git防火墙", event: "tool_call", matcher: "bash", actionKind: "block", action: { kind: "block", deny: ["git\\s+push.*--force"] }, actionPreview: "拦截 1 条规则", blocking: true, scope: "project", enabled: true }
  ],
  hooksEnabled: true,
  automation: DEMO_AUTOMATION_TASKS,
  automationRuns: DEMO_AUTOMATION_RUNS,
  // bootstrap 里的作品清单要与 demoGalleryApps 同源（否则 demo 冷启动先显示空、
  // 随后被推送覆盖——真实运行时同理，这正是「重启后作品没了」的成因）。
  gallery: [],
  diagnostics: []
};

/** 离线演示的定时任务列表（automation.* 命令维护）；初始即带演示数据。 */
let demoAutomation: AutomationTask[] = structuredClone(DEMO_AUTOMATION_TASKS);

/** 离线演示的运行历史（automation.run 模拟追加 + automation-runs 推送）。 */
let demoAutomationRuns: AutomationRunRecord[] = structuredClone(DEMO_AUTOMATION_RUNS);

function emit(message: RuntimeMessage): void {
  for (const listener of listeners) listener(message);
}

function emitBrowserPreview(update: Partial<BrowserPreviewState>): BrowserPreviewState {
  browserPreviewState = { ...browserPreviewState, ...update };
  for (const listener of browserPreviewListeners) listener(structuredClone(browserPreviewState));
  return structuredClone(browserPreviewState);
}

function emitTerminalData(terminalId: string, event: TerminalEventData): void {
  for (const listener of terminalListeners.get(terminalId) ?? []) listener(event);
}

function normalizeDemoBrowserUrl(input: string): string {
  const value = input.trim();
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/iu.test(value);
  return /^[a-z][a-z\d+.-]*:\/\//iu.test(value) ? value : `${local ? "http" : "https"}://${value}`;
}

function updateSnapshot(update: Partial<RuntimeSnapshot>): void {
  Object.assign(demoSnapshot, update);
  emit({ type: "state", snapshot: structuredClone(demoSnapshot) });
}

function activeDemoAgent(): AgentProfile {
  return demoSettings.agents.find((agent) => agent.id === demoSettings.currentAgentId && !agent.archived)
    ?? demoSettings.agents.find((agent) => agent.id === "default")
    ?? demoDefaultAgent;
}

function applyDemoAgentSkillOverrides(): void {
  const overrides = activeDemoAgent().skillOverrides;
  demoResources.skills = demoResources.skills.map((skill) => ({
    ...skill,
    enabled: overrides?.[skill.id] ?? skill.defaultEnabled
  }));
}

function recordDemoWorkspace(workspaces: RecentWorkspace[], path: string): RecentWorkspace[] {
  const key = demoWorkspaceKey(path);
  const previous = workspaces.find((item) => demoWorkspaceKey(item.path) === key);
  return [{ path, openedAt: Date.now(), ...(previous?.missing ? { missing: true } : {}) }, ...workspaces.filter((item) => demoWorkspaceKey(item.path) !== key)].slice(0, 30);
}

/** 演示默认工作区路径：未自定义时回退固定内置目录（浏览器演示没有真实 agentDir）。 */
const DEMO_BUILTIN_DEFAULT = "D:\\Projects\\chat-anytime-demo";

function demoWorkspaceKey(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

function demoDefaultPath(): string {
  return demoSettings.defaultWorkspace ?? DEMO_BUILTIN_DEFAULT;
}

function demoAgentName(agentId: string): string {
  return demoSettings.agents.find((agent) => agent.id === agentId)?.name ?? agentId;
}

function demoSessionId(path: string): string {
  return path.replace(/.*[\\/]/u, "").replace(/\.jsonl$/u, "");
}

function demoRecentSessionFor(workspace: string, agentId?: string): RuntimeSnapshot["sessions"][number] | undefined {
  const key = demoWorkspaceKey(workspace);
  return [...demoSnapshot.sessions]
    .filter((item) => demoWorkspaceKey(item.workspace) === key && (!agentId || item.agentId === agentId))
    .sort((left, right) => right.modifiedAt - left.modifiedAt)[0];
}

/** 打开工作区：跨助手取该工作区最近会话；没有则用当前默认助手新建空白会话。 */
function demoOpenWorkspace(path: string): void {
  const workspace = path.trim() || demoDefaultPath();
  demoSettings.lastWorkspace = workspace;
  const recent = demoRecentSessionFor(workspace);
  if (recent) {
    demoSettings.currentAgentId = recent.agentId;
    resetDemoContext(2_600);
    updateSnapshot({
      workspace,
      agentId: recent.agentId,
      agentName: demoAgentName(recent.agentId),
      sessionId: recent.id,
      messages: [],
      executions: [],
      contextUsage: demoContextUsage(),
      planMode: false,
      recentWorkspaces: recordDemoWorkspace(demoSnapshot.recentWorkspaces, workspace)
    });
    applyDemoAgentSkillOverrides();
    emit({ type: "resources", resources: structuredClone(demoResources) });
    return;
  }
  const agent = activeDemoAgent();
  const summary: RuntimeSnapshot["sessions"][number] = {
    id: "new-demo-session",
    path: "new-demo-session.jsonl",
    workspace,
    agentId: agent.id,
    title: "新话题",
    modifiedAt: Date.now(),
    messageCount: 0
  };
  resetDemoContext(0);
  updateSnapshot({
    workspace,
    agentId: agent.id,
    agentName: agent.name,
    sessionId: summary.id,
    messages: [],
    executions: [],
    contextUsage: demoContextUsage(),
    planMode: false,
    sessions: [summary, ...demoSnapshot.sessions.filter((item) => item.id !== summary.id)],
    recentWorkspaces: recordDemoWorkspace(demoSnapshot.recentWorkspaces, workspace)
  });
}

/** 在**当前工作区**切到某助手：优先打开该助手最近会话，没有则新建（不改变工作区）。 */
function demoOpenAgentInCurrentWorkspace(agentId: string): void {
  const agent = demoSettings.agents.find((item) => item.id === agentId && !item.archived) ?? activeDemoAgent();
  const workspace = demoSnapshot.workspace ?? demoDefaultPath();
  const recent = demoRecentSessionFor(workspace, agent.id);
  demoSettings.currentAgentId = agent.id;
  if (recent) {
    resetDemoContext(2_600);
    updateSnapshot({ workspace, agentId: agent.id, agentName: agent.name, sessionId: recent.id, messages: [], executions: [], contextUsage: demoContextUsage(), planMode: false });
  } else {
    const summary: RuntimeSnapshot["sessions"][number] = {
      id: "new-demo-session",
      path: "new-demo-session.jsonl",
      workspace,
      agentId: agent.id,
      title: "新话题",
      modifiedAt: Date.now(),
      messageCount: 0
    };
    resetDemoContext(0);
    updateSnapshot({ workspace, agentId: agent.id, agentName: agent.name, sessionId: summary.id, messages: [], executions: [], contextUsage: demoContextUsage(), planMode: false, sessions: [summary, ...demoSnapshot.sessions.filter((item) => item.id !== summary.id)] });
  }
  applyDemoAgentSkillOverrides();
  emit({ type: "resources", resources: structuredClone(demoResources) });
}

/** 演示会话全文检索：标题/工作区 + 当前会话消息正文（不返回归档会话）。 */
function demoSearchSessions(query: string): import("../../shared/protocol").SessionSearchHit[] {
  const terms = query.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean);
  if (terms.length === 0) return [];
  const hits: import("../../shared/protocol").SessionSearchHit[] = [];
  for (const session of demoSnapshot.sessions) {
    const metadata = `${session.title} ${session.workspace}`.toLowerCase();
    let role: "user" | "assistant" = "user";
    let timestamp = session.modifiedAt;
    let snippet = session.title;
    let score = 50;
    let matched = terms.every((term) => metadata.includes(term));
    if (session.id === demoSnapshot.sessionId) {
      for (const message of demoSnapshot.messages) {
        const text = message.blocks
          .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
          .map((block) => block.text)
          .join("\n");
        if (terms.every((term) => text.toLowerCase().includes(term))) {
          matched = true;
          role = message.role === "assistant" ? "assistant" : "user";
          timestamp = message.timestamp;
          snippet = text.length > 160 ? `${text.slice(0, 160)}…` : text;
          score = 100;
          break;
        }
      }
    }
    if (!matched) continue;
    hits.push({
      sessionId: session.id,
      path: session.path,
      title: session.title,
      workspace: session.workspace,
      agentId: session.agentId,
      ...(session.archived ? { archived: true } : {}),
      modifiedAt: session.modifiedAt,
      timestamp,
      role,
      snippet,
      score
    });
  }
  return hits.sort((left, right) => right.score - left.score || right.modifiedAt - left.modifiedAt);
}

/** 演示队列增删后按 kind 重排下标，保持与真实运行时一致的寻址方式。 */
function reindexDemoQueue(queue: import("../../shared/protocol").QueuedMessage[]): import("../../shared/protocol").QueuedMessage[] {
  const counters: Record<"steering" | "followUp", number> = { steering: 0, followUp: 0 };
  return queue.map((item) => ({ ...item, index: counters[item.kind]++ }));
}

function sendDemoPrompt(text: string): void {
  const activeId = demoSnapshot.sessionId;
  const promptTimestamp = Date.now();
  updateSnapshot({
    busy: true,
    status: "CA 正在工作",
    messages: [...demoSnapshot.messages, { id: `user-${promptTimestamp}`, role: "user", timestamp: promptTimestamp, blocks: [{ type: "text", text }] }],
    sessions: demoSnapshot.sessions.map((item) => item.id === activeId ? { ...item, runStatus: "running" as const } : item)
  });
  setTimeout(() => {
    const replyText = `已收到：${text}`;
    growDemoContext(text, replyText);
    const next = demoSnapshot.queuedMessages.find((item) => item.kind === "followUp");
    updateSnapshot({
      busy: false,
      status: "就绪",
      contextUsage: demoContextUsage(),
      messages: [...demoSnapshot.messages, { id: `demo-reply-${Date.now()}`, role: "assistant", timestamp: Date.now(), blocks: [{ type: "text", text: replyText }] }],
      sessions: demoSnapshot.sessions.map((item) => item.id === activeId ? { ...item, runStatus: "completed" as const } : item),
      ...(next ? { queuedMessages: reindexDemoQueue(demoSnapshot.queuedMessages.filter((item) => item !== next)) } : {})
    });
    if (next) sendDemoPrompt(next.text);
  }, 80);
}

export function createDemoApi(): DesktopApi {
  return {
    async bootstrap(): Promise<DesktopBootstrap> {
      return {
        platform: "browser-demo",
        version: "0.1.0",
        settings: structuredClone(demoSettings),
        runtime: structuredClone(demoSnapshot),
        resources: { ...structuredClone(demoResources), gallery: structuredClone(demoGalleryApps) },
        galleryServices: structuredClone(demoGalleryServices),
        catalog: {
          providers: [
            { id: "anthropic", name: "Anthropic", configured: true, authSource: "demo", enabled: true },
            { id: "openai", name: "OpenAI", configured: false, enabled: false },
            { id: "chatanytime-openai-compatible", name: "自定义 OpenAI 兼容服务", configured: false, enabled: true }
          ],
          models: [
            { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", configured: true, input: ["text", "image"], imageInput: true, providerEnabled: true },
            { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6", configured: true, input: ["text"], imageInput: false, providerEnabled: true }
          ]
        }
      };
    },
    async chooseWorkspace(): Promise<string> {
      return demoSnapshot.workspace ?? "D:\\Projects\\chat-anytime-demo";
    },
    async chooseAttachments(): Promise<import("../../shared/protocol").AttachmentImportOutcome> { return { attachments: [], errors: [] }; },
    async importAttachments(): Promise<import("../../shared/protocol").AttachmentImportOutcome> { return { attachments: [], errors: [] }; },
    // 浏览器演示环境没有本机文件系统：拖拽/粘贴的文件一律走内联图片分支或直接忽略。
    getPathForFile(): string { return ""; },
    async readClipboardImage(): Promise<{ data: string } | undefined> { return undefined; },
    async choosePreviewFile(): Promise<import("../../shared/protocol").WorkspaceFilePreview> {
      return { relativePath: "README.md", name: "README.md", kind: "markdown", language: "markdown", size: 70, content: "# CA\n\n- Electron 主进程\n- CA 工具进程\n- React 渲染进程\n" };
    },
    async readWorkspaceFile(relativePath: string, _workspace?: string): Promise<import("../../shared/protocol").WorkspaceFilePreview> {
      if (relativePath === "demo.png") {
        return { relativePath, name: "demo.png", kind: "image", mimeType: "image/png", size: 3775, data: demoPngData, workspace: demoSnapshot.workspace };
      }
      if (relativePath === "src/runtime.ts") {
        return { relativePath, name: "runtime.ts", kind: "code", language: "typescript", size: 96, content: "export const runtime = {\n  status: \"ready\",\n  process: \"utility\"\n};\n" };
      }
      if (relativePath === "README.md") {
        return { relativePath, name: "README.md", kind: "markdown", language: "markdown", size: 70, content: "# CA\n\n- Electron 主进程\n- CA 工具进程\n- React 渲染进程\n" };
      }
      if (relativePath.endsWith(".pdf")) {
        return { relativePath, name: "spec.pdf", kind: "pdf", size: 2048, workspace: demoSnapshot.workspace };
      }
      throw new Error(`找不到演示文件：${relativePath}`);
    },
    async writeWorkspaceFile(relativePath: string, content: string, _workspace?: string): Promise<import("../../shared/protocol").WorkspaceFileWriteResult> {
      return { saved: true, size: new Blob([content]).size, relativePath };
    },
    async listWorkspaceDirectory(_workspace?: string, _relativePath?: string): Promise<import("../../shared/protocol").WorkspaceDirectoryListing> {
      return { relativePath: "", entries: [{ name: "src", relativePath: "src", kind: "directory" }, { name: "demo.png", relativePath: "demo.png", kind: "file" }, { name: "README.md", relativePath: "README.md", kind: "file" }] };
    },
    async searchWorkspaceFiles(_workspace?: string, query?: string): Promise<import("../../shared/protocol").WorkspaceFileSearchResult> {
      const entries = [
        { name: "src", relativePath: "src", kind: "directory" as const },
        { name: "runtime.ts", relativePath: "src/runtime.ts", kind: "file" as const },
        { name: "demo.png", relativePath: "demo.png", kind: "file" as const },
        { name: "README.md", relativePath: "README.md", kind: "file" as const }
      ];
      const needle = (query ?? "").trim().toLowerCase().replaceAll("\\", "/");
      const matched = needle
        ? entries.filter((entry) => entry.relativePath.toLowerCase().includes(needle))
        : entries;
      return { entries: matched.slice(0, 30) };
    },
    async createWorkspaceFile(_workspace: string, relativePath: string): Promise<import("../../shared/protocol").WorkspaceEntryResult> {
      return { relativePath };
    },
    async createWorkspaceDirectory(_workspace: string, relativePath: string): Promise<import("../../shared/protocol").WorkspaceEntryResult> {
      return { relativePath };
    },
    async deleteWorkspaceEntry(_workspace: string, relativePath: string): Promise<import("../../shared/protocol").WorkspaceEntryResult> {
      return { relativePath };
    },
    async renameWorkspaceEntry(_workspace: string, relativePath: string, newName: string): Promise<import("../../shared/protocol").WorkspaceEntryResult> {
      const parent = relativePath.includes("/") ? relativePath.slice(0, relativePath.lastIndexOf("/") + 1) : "";
      return { relativePath: `${parent}${newName}` };
    },
    async revealInExplorer(_workspace: string, _relativePath?: string): Promise<void> {
      // 浏览器演示环境没有系统文件管理器可打开。
    },
    async readWorkspaceFileBytes(_workspace: string, _relativePath: string): Promise<Uint8Array> {
      return new Uint8Array();
    },
    async readWorkspaceFileDiff(_workspace: string, relativePath: string): Promise<{ patch: string } | undefined> {
      return {
        patch: [
          `diff --git a/${relativePath} b/${relativePath}`,
          "--- a/" + relativePath,
          "+++ b/" + relativePath,
          "@@ -1,2 +1,3 @@",
          " // 演示模式变更预览",
          "+// 新增交付物变更示例行"
        ].join("\n")
      };
    },
    async openWorkspaceFileDefault(_workspace: string, _relativePath: string): Promise<void> {
      // 浏览器演示环境不拉起本机应用。
    },
    async listFileApplications(_workspace: string, _relativePath: string): Promise<import("../../shared/protocol").FileApplicationInfo[]> {
      return [];
    },
    async openWorkspaceFileWithApp(_workspace: string, _relativePath: string, _appId: string): Promise<void> {
      // 浏览器演示环境不拉起本机应用。
    },
    async convertOfficeToPdf(_workspace: string, _relativePath: string): Promise<import("../../shared/protocol").OfficePdfConvertResult> {
      return { ok: false, reason: "no-engine", message: "演示环境不支持本机 PDF 转换" };
    },
    async workspaceDirectoryExists(_path: string): Promise<boolean> {
      // 演示工作区是虚拟路径：声称存在，否则「继续开发」在演示里会被判定为失效。
      return true;
    },
    async statWorkspaceFile(_workspace: string, relativePath: string): Promise<import("../../shared/protocol").WorkspaceFileStat> {
      return { name: relativePath.split("/").at(-1) ?? relativePath, relativePath, size: 1024 };
    },
    async galleryFileUrl(filePath: string): Promise<string> {
      // 演示环境没有本地静态服务：给一个不可达的 loopback 地址，让浏览器 tab 的地址栏可读。
      return `http://127.0.0.1:0/w/demo/1/${encodeURIComponent(filePath)}`;
    },
    async widgetRuntimeUrl(): Promise<string | undefined> {
      return undefined;
    },
    async galleryThumb(fileName: string): Promise<string | undefined> {
      // 演示环境没有缩略图落盘：给一个内置 SVG 封面（真实路径是截取/生成的 PNG）。
      return fileName === DEMO_GALLERY_COVER ? demoGalleryCoverDataUrl : undefined;
    },
    async galleryAwaitService(): Promise<GalleryServiceProbe> {
      // 演示环境没有真进程也没有真端口：服务型作品按「已经在跑」回报，走
      // 「已起好就直接开浏览器」那条最短路径（否则演示里会开一条注定失败的
      // 启动流程，把一个能看的 demo 演成坏掉的）。
      return { ok: true };
    },
    async galleryServiceStart(input: GalleryServiceStartRequest): Promise<GalleryServiceStartResult> {
      // 演示：不 spawn，直接在看板上造一条「运行中」的记录（拿掉旧的同作品记录）。
      const record: GalleryServiceRecord = {
        id: `demo-svc-${demoGalleryServices.length + 1}`,
        appId: input.appId,
        title: input.title,
        command: input.command,
        cwd: input.cwd,
        status: "running",
        ready: true,
        startedAt: Date.now(),
        pid: 12_000 + demoGalleryServices.length,
        note: "演示环境：模拟运行（不会真的起进程）",
        log: `> ${input.command}
[demo] 服务已在后台运行（演示环境不启动真进程）
`
      };
      if (input.url) record.url = input.url;
      if (input.ownerPanelId) record.ownerPanelId = input.ownerPanelId;
      demoGalleryServices = [record, ...demoGalleryServices.filter((item) => item.appId !== input.appId)];
      emit({ type: "gallery.services", services: structuredClone(demoGalleryServices) });
      return { ok: true, record: structuredClone(record), reused: false, external: false };
    },
    async galleryServiceStop(id: string): Promise<boolean> {
      demoGalleryServices = demoGalleryServices.filter((item) => item.id !== id);
      emit({ type: "gallery.services", services: structuredClone(demoGalleryServices) });
      return true;
    },
    async galleryServiceRestart(id: string): Promise<GalleryServiceStartResult> {
      const record = demoGalleryServices.find((item) => item.id === id);
      if (!record) return { ok: false, message: "这个服务已经不在看板里了" };
      demoGalleryServices = demoGalleryServices.map((item) =>
        item.id === id ? { ...item, status: "running" as const, ready: true, startedAt: Date.now(), endedAt: undefined, note: "演示环境：模拟重启" } : item
      );
      emit({ type: "gallery.services", services: structuredClone(demoGalleryServices) });
      const restarted = demoGalleryServices.find((item) => item.id === id);
      return restarted ? { ok: true, record: structuredClone(restarted), reused: false, external: false } : { ok: false, message: "重启失败" };
    },
    async galleryOpenPanel(): Promise<{ ok: boolean; message?: string }> {
      // 演示环境只有一个渲染进程，开不出独立窗口宿主：如实拒绝，不伪造成功。
      return { ok: false, message: "演示环境不支持面板窗口（需要 Electron 主进程）" };
    },
    async galleryDockPanel(): Promise<{ ok: boolean; message?: string }> {
      return { ok: false, message: "演示环境不支持停靠微应用（需要 Electron 主进程）" };
    },
    async galleryDockLayout(): Promise<void> {
      // 演示环境无原生停靠视图
    },
    async galleryDockReload(): Promise<void> {
      // 演示环境无原生停靠视图
    },
    async galleryDockClose(): Promise<boolean> {
      return false;
    },
    async galleryUndockPanel(): Promise<{ ok: boolean; message?: string }> {
      return { ok: false, message: "演示环境不支持面板窗口（需要 Electron 主进程）" };
    },
    async galleryWorkspacePinsGet(): Promise<Record<string, string[]>> {
      return {};
    },
    async galleryWorkspacePinsSet(): Promise<Record<string, string[]>> {
      return {};
    },
    async galleryDataMeasure(): Promise<GalleryDataResult> {
      // 演示环境没有真面板 origin：给一份形状合法的样本用量，让对话框可看（不伪造「已持久化」以外的行为）。
      return {
        ok: true,
        usage: {
          origin: "pidesktop-file://w-gallery-demo-1",
          localStorageBytes: 2048,
          keys: [
            { key: "weave.state", bytes: 1800 },
            { key: "weave.prefs", bytes: 248 }
          ],
          storageBytes: 4096,
          quotaBytes: 1073741824,
          persisted: true,
          databaseNames: ["weave-vault"]
        }
      };
    },
    async galleryDataClear(): Promise<GalleryDataClearResult> {
      // 演示环境没有真存储可清：如实回成功（真实路径会连同面板窗口一起重载）。
      return { ok: true };
    },
    async galleryPickPath(): Promise<{ ok: true; relativePath?: string; canceled?: boolean } | { ok: false; message: string }> {
      return { ok: false, message: "演示环境不支持本地文件选择对话框" };
    },
    async galleryChooseExportPath(): Promise<{ ok: true; filePath?: string; canceled?: boolean }> {
      return { ok: true, canceled: true };
    },
    async galleryChooseImportPackage(): Promise<{ ok: true; filePath?: string; canceled?: boolean }> {
      return { ok: true, canceled: true };
    },
    async galleryChooseForkDirectory(): Promise<{ ok: true; dirPath?: string; canceled?: boolean }> {
      return { ok: true, canceled: true };
    },
    async themeImport(): Promise<ThemeImportOutcome> {
      // 演示环境没有文件系统也没有原生对话框：如实告知，不伪造一个成功的导入
      // （与 galleryThumb / galleryAwaitService 同口径的降级态度）。
      return { ok: false, message: "演示环境不支持主题文件导入（需要真实文件系统与系统对话框）" };
    },
    async themePromote(): Promise<void> {
      // 演示环境没有磁盘上的主题资产可归位。
    },
    async themeChooseUpload(): Promise<string | undefined> {
      return undefined;
    },
    async browserPreview(command: BrowserPreviewCommand): Promise<BrowserPreviewState> {
      if (command.type === "close") {
        return emitBrowserPreview({ attached: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false, error: undefined });
      }
      if (command.type === "navigate") {
        const url = normalizeDemoBrowserUrl(command.url);
        // 演示环境的下载卡片：首次导航时投一张，用来看清「保存 / 另存为… / 取消」
        // 横幅与倒计时（演示环境不会真的下载任何东西）。
        const sample: Partial<BrowserPreviewState> = demoSampleDownloadShown ? {} : { pendingDownloads: [demoSampleDownload()], downloadPrefs: demoDownloadPrefs };
        demoSampleDownloadShown = true;
        return emitBrowserPreview({ attached: false, url, title: "浏览器演示", loading: false, error: "网页内容仅在 Electron 桌面窗口中显示", ...sample });
      }
      // 人工下载的设置与决策：演示环境只维护内存状态（无落盘、无系统对话框）。
      if (command.type === "download-prefs") return emitBrowserPreview({ downloadPrefs: demoDownloadPrefs });
      if (command.type === "download-prefs-set") {
        demoDownloadPrefs = {
          dir: command.dir !== undefined && command.dir.trim() ? command.dir.trim() : demoDownloadPrefs.dir,
          ask: command.ask ?? demoDownloadPrefs.ask
        };
        return emitBrowserPreview({ downloadPrefs: demoDownloadPrefs });
      }
      if (command.type === "download-decision") {
        const current = browserPreviewState.pendingDownloads ?? [];
        const decided = current.find((item) => item.id === command.id);
        const rest = current.filter((item) => item.id !== command.id);
        return emitBrowserPreview({
          pendingDownloads: rest.length > 0 ? rest : undefined,
          downloadNotice: decided
            ? { text: command.action === "cancel" ? `已取消下载：${decided.filename}` : `已保存到 ${decided.directory}`, tone: "info", at: Date.now() }
            : undefined
        });
      }
      // tab-meta：作品「运行」的元信息。读路径只回镜像（与主进程同语义——
      // 不传字段 = 读，绝不编造值），写路径存起来并随状态推一帧。
      if (command.type === "tab-meta") {
        const tabId = command.tabId ?? "default";
        if (command.initialUrl === undefined && command.galleryId === undefined) {
          const meta = demoTabMeta.get(tabId) ?? {};
          return { ...structuredClone(browserPreviewState), ...meta };
        }
        const next = { ...demoTabMeta.get(tabId) };
        if (command.initialUrl !== undefined) next.initialUrl = command.initialUrl || undefined;
        if (command.galleryId !== undefined) next.galleryId = command.galleryId || undefined;
        demoTabMeta.set(tabId, next);
        return emitBrowserPreview(next);
      }
      // pick-mode 在浏览器演示环境无原生视图可点选，静默忽略。
      return structuredClone(browserPreviewState);
    },
      async browserAutomationCancel(_tabId: string): Promise<void> {
        // 浏览器演示环境没有原生自动化操作可取消。
      },
      async browserAutomationControl(_tabId: string, _action: "takeover" | "resume"): Promise<void> {
        // 浏览器演示环境没有原生自动化接管状态。
      },
    async terminal(command: TerminalCommand): Promise<void> {
      if (command.type === "create") {
        emitTerminalData(command.terminalId, { type: "error", terminalId: command.terminalId, message: "终端仅在 Electron 桌面窗口中可用" });
      }
    },
    async ssh(command: SshCommand): Promise<SshCommandResult> {
      if (command.type === "hosts") return { kind: "hosts", hosts: [], groups: [], connectedHostIds: [] };
      if (command.type === "triage.list") return { kind: "triage-batches", batches: [] };
      if (command.type.startsWith("triage.")) throw new Error("SSH 后台排查仅在 Electron 桌面窗口中可用");
      if (command.type === "connect") {
        for (const listener of sshDataListeners.get(command.terminalId) ?? []) {
          listener({ type: "error", terminalId: command.terminalId, message: "SSH 连接仅在 Electron 桌面窗口中可用" });
        }
        return { kind: "connect" };
      }
      // 文件传输在演示环境同样不可用：回空列表/发错误事件而不是静默成功，
      // 免 demo 里看到“操作无反应”的假象。
      if (command.type === "sftp.list") return { kind: "sftp-listing", path: "/", entries: [] };
      if (command.type === "sftp.mkdir" || command.type === "sftp.create-file" || command.type === "sftp.rename" || command.type === "sftp.delete" || command.type === "sftp.read-text" || command.type === "sftp.write-text") {
        throw new Error("SSH 远端文件管理仅在 Electron 桌面窗口中可用");
      }
      if (command.type === "sftp.upload" || command.type === "sftp.download") {
        for (const listener of sshDataListeners.get(command.terminalId) ?? []) {
          listener({
            type: "transfer",
            terminalId: command.terminalId,
            transferId: command.transferId,
            direction: command.type === "sftp.upload" ? "upload" : "download",
            name: "demo",
            state: "error",
            transferred: 0,
            total: 0,
            error: "SSH 文件传输仅在 Electron 桌面窗口中可用"
          });
        }
        return { kind: "void" };
      }
      return { kind: "void" };
    },
    async chooseSshUploadFiles(): Promise<string[]> {
      return [];
    },
    async send(command: RuntimeCommand): Promise<void> {
      switch (command.type) {
        case "thinking.select":
          updateSnapshot({ thinkingLevel: command.level });
          break;
        case "model.select":
          updateSnapshot({ model: { provider: command.provider, id: command.id } });
          break;
        case "workspace.open":
          demoOpenWorkspace(command.path);
          break;
        case "workspace.group.save": {
          const existing = demoSnapshot.workspaceGroups ?? [];
          const id = command.group.id ?? `grp_demo_${Date.now().toString(36)}`;
          const now = Date.now();
          const aliases = Array.isArray(command.group.aliases)
            ? command.group.aliases
            : typeof command.group.aliases === "string"
              ? command.group.aliases.split(/[,，;；\n]+/u).map((s) => s.trim()).filter(Boolean)
              : [];
          const nextGroup = {
            id,
            name: command.group.name.trim(),
            aliases,
            ...(command.group.note?.trim() ? { note: command.group.note.trim() } : {}),
            workspaces: command.group.workspaces,
            ...(command.group.defaultAgentId ? { defaultAgentId: command.group.defaultAgentId } : {}),
            ...(command.group.accessMode ? { accessMode: command.group.accessMode } : {}),
            ...(command.group.worktreeIsolation ? { worktreeIsolation: true } : {}),
            createdAt: now,
            updatedAt: now,
            homeWorkspace: `/demo-groups/${id}/workspace`
          };
          const memberKeys = new Set(command.group.workspaces.map((ws) => demoWorkspaceKey(ws)));
          const cleaned = existing
            .filter((g) => g.id !== id)
            .map((g) => ({ ...g, workspaces: g.workspaces.filter((ws) => !memberKeys.has(demoWorkspaceKey(ws))) }));
          updateSnapshot({ workspaceGroups: [...cleaned, nextGroup] });
          break;
        }
        case "workspace.group.delete": {
          const remaining = (demoSnapshot.workspaceGroups ?? []).filter((g) => g.id !== command.groupId);
          updateSnapshot({ workspaceGroups: remaining });
          break;
        }
        case "workspace.group.assign": {
          const key = demoWorkspaceKey(command.workspace);
          const next = (demoSnapshot.workspaceGroups ?? []).map((g) => {
            const stripped = g.workspaces.filter((ws) => demoWorkspaceKey(ws) !== key);
            if (g.id === command.groupId) return { ...g, workspaces: [...stripped, command.workspace] };
            return { ...g, workspaces: stripped };
          });
          updateSnapshot({ workspaceGroups: next });
          break;
        }
        case "workspace.group.newSession": {
          const target = (demoSnapshot.workspaceGroups ?? []).find((g) => g.id === command.groupId);
          if (target?.homeWorkspace) demoOpenWorkspace(target.homeWorkspace);
          break;
        }
        case "workspace.forget": {
          // 仅从最近列表移除，不碰会话；当前工作区被移除时回落到最近一个工作区。
          const forgotKey = demoWorkspaceKey(command.path);
          const remaining = demoSnapshot.recentWorkspaces.filter((item) => demoWorkspaceKey(item.path) !== forgotKey);
          const forgettingActive = demoSnapshot.workspace !== undefined && demoWorkspaceKey(demoSnapshot.workspace) === forgotKey;
          updateSnapshot({ recentWorkspaces: remaining });
          if (forgettingActive) {
            const fallback = remaining[0]?.path ?? demoDefaultPath();
            demoOpenWorkspace(fallback);
          }
          break;
        }
        case "agent.select": {
          const selected = demoSettings.agents.find((item) => item.id === command.agentId && !item.archived);
          if (!selected) throw new Error("Agent 不存在或已归档");
          demoSettings.currentAgentId = selected.id;
          // openSession=false：只改默认助手（automation.run.open 的跨角色定位用），
          // 不切换会话，也不切换工作区。
          if (command.openSession === false) {
            applyDemoAgentSkillOverrides();
            emit({ type: "resources", resources: structuredClone(demoResources) });
            break;
          }
          demoOpenAgentInCurrentWorkspace(selected.id);
          break;
        }
        case "agent.save": {
          const index = demoSettings.agents.findIndex((agent) => agent.id === command.agent.id);
          if (index >= 0) demoSettings.agents[index] = structuredClone(command.agent);
          else demoSettings.agents.push(structuredClone(command.agent));
          if (demoSettings.currentAgentId === command.agent.id) {
            updateSnapshot({ agentName: command.agent.name });
            applyDemoAgentSkillOverrides();
            emit({ type: "resources", resources: structuredClone(demoResources) });
          }
          break;
        }
        case "agent.archive": {
          const agent = demoSettings.agents.find((item) => item.id === command.agentId);
          if (agent && agent.id !== "default") agent.archived = command.archived;
          if (demoSettings.currentAgentId === command.agentId) {
            demoSettings.currentAgentId = "default";
            updateSnapshot({ agentId: "default", agentName: demoDefaultAgent.name, sessionId: "default-demo-session", messages: [] });
            applyDemoAgentSkillOverrides();
            emit({ type: "resources", resources: structuredClone(demoResources) });
          }
          break;
        }
        case "settings.save": {
          demoSettings.model = command.settings.model;
          demoSettings.thinkingLevel = command.settings.thinkingLevel;
          demoSettings.accessMode = command.settings.accessMode;
          demoSettings.appearance = structuredClone(command.settings.appearance);
          demoSettings.browser = command.settings.browser;
          demoSettings.computer = command.settings.computer;
          // 改 defaultWorkspace 只更新兜底值，不切换当前工作区。
          demoSettings.defaultWorkspace = command.settings.defaultWorkspace;
          updateSnapshot({ model: command.settings.model, thinkingLevel: command.settings.thinkingLevel });
          break;
        }
        case "appearance.save":
          demoSettings.appearance = structuredClone(command.appearance);
          break;
        case "session.new": {
          const workspace = command.workspace ?? demoSnapshot.workspace ?? demoDefaultPath();
          const targetAgent = command.agentId
            ? demoSettings.agents.find((agent) => agent.id === command.agentId && !agent.archived)
            : activeDemoAgent();
          if (!targetAgent) {
            if (command.requestId) {
              emit({ type: "session.new-result", requestId: command.requestId, ok: false, error: "目标助手不存在或已归档" });
              break;
            }
            throw new Error("目标助手不存在或已归档");
          }
          demoSettings.currentAgentId = targetAgent.id;
          demoSettings.lastWorkspace = workspace;
          const summary: RuntimeSnapshot["sessions"][number] = {
            id: command.requestId ? `new-demo-session-${command.requestId}` : "new-demo-session",
            path: "new-demo-session.jsonl",
            workspace,
            agentId: targetAgent.id,
            title: "新话题",
            modifiedAt: Date.now(),
            messageCount: 0
          };
          resetDemoContext(0);
          updateSnapshot({
            workspace,
            agentId: targetAgent.id,
            agentName: targetAgent.name,
            messages: [],
            executions: [],
            sessionId: summary.id,
            contextUsage: demoContextUsage(),
            planMode: false,
            sessions: [summary, ...demoSnapshot.sessions.filter((item) => item.id !== summary.id)],
            recentWorkspaces: recordDemoWorkspace(demoSnapshot.recentWorkspaces, workspace)
          });
          applyDemoAgentSkillOverrides();
          emit({ type: "resources", resources: structuredClone(demoResources) });
          if (command.requestId) emit({ type: "session.new-result", requestId: command.requestId, ok: true, sessionId: summary.id });
          break;
        }
        case "session.cancel-new":
          // 演示环境同步创建话题，收到取消时不删除已经创建的会话。
          break;
        case "session.fork": {
          const source = demoSnapshot.sessions.find((item) => item.id === (command.sessionId ?? demoSnapshot.sessionId));
          const workspace = source?.workspace ?? demoSnapshot.workspace ?? demoDefaultPath();
          const agentId = source?.agentId ?? demoSnapshot.agentId;
          const now = Date.now();
          const sessionId = command.requestId ? `fork-demo-${command.requestId}` : `fork-demo-${now}`;
          const path = `${sessionId}.jsonl`;
          const fork = {
            parentSessionId: source?.id ?? demoSnapshot.sessionId ?? "demo",
            parentSessionPath: source?.path ?? "demo.jsonl",
            ...(source?.title ? { parentTitle: source.title } : {}),
            ...(command.turnIndex !== undefined ? { fromTurnIndex: command.turnIndex } : {}),
            mode: (command.targetRole === "user" ? "before-user" : "after-assistant") as "before-user" | "after-assistant",
            forkedAt: now
          };
          const summary: RuntimeSnapshot["sessions"][number] = {
            id: sessionId,
            path,
            workspace,
            agentId,
            title: command.title ?? `${source?.title ?? "会话"} · ${command.turnIndex ? `第 ${command.turnIndex} 轮` : ""}分支`,
            modifiedAt: now,
            messageCount: demoSnapshot.messages.length,
            fork
          };
          updateSnapshot({
            sessions: [summary, ...demoSnapshot.sessions.filter((item) => item.id !== sessionId)]
          });
          if (command.requestId) {
            emit({
              type: "session.fork-result",
              requestId: command.requestId,
              ok: true,
              sessionId,
              path,
              workspace,
              agentId,
              fork
            });
          }
          break;
        }
        case "session.open": {
          const workspace = command.workspace ?? demoSnapshot.workspace ?? demoDefaultPath();
          const summary = demoSnapshot.sessions.find((item) => item.path === command.path || item.id === demoSessionId(command.path));
          const targetAgent = command.agentId
            ? demoSettings.agents.find((agent) => agent.id === command.agentId && !agent.archived)
            : demoSettings.agents.find((agent) => agent.id === (summary?.agentId ?? demoSnapshot.agentId));
          if (!targetAgent) throw new Error("会话归属助手不存在或已归档");
          // activate=false（分屏背景格）：不改变全局镜像，真实运行时由 session.watch 单独供水合。
          if (command.activate === false) break;
          demoSettings.currentAgentId = targetAgent.id;
          demoSettings.lastWorkspace = workspace;
          resetDemoContext(2_600);
          updateSnapshot({
            workspace,
            agentId: targetAgent.id,
            agentName: targetAgent.name,
            sessionId: summary?.id ?? demoSessionId(command.path),
            messages: [],
            executions: [],
            contextUsage: demoContextUsage(),
            planMode: false,
            recentWorkspaces: recordDemoWorkspace(demoSnapshot.recentWorkspaces, workspace)
          });
          applyDemoAgentSkillOverrides();
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "session.planMode":
          updateSnapshot({ planMode: command.enabled });
          break;
        case "session.computerMode":
          // 电脑控制模式会话级开关：真实运行时还会重算活动工具集（computer_* 注入/
          // 移除），演示端只须同步快照让顶栏按钮跟随。
          updateSnapshot({ computerMode: command.enabled });
          break;
        // —— 作品（Gallery）：演示端在内存里模拟清单与推送（不落盘）。——
        case "gallery.publish": {
          const draft = command.draft;
          // 演示端也按同一套 path/entry 与 appId 身份规则登记；不伪造文件系统校验。
          const resolution = resolveGalleryPublish({ apps: demoGalleryApps, draft, workspace: demoSnapshot.workspace ?? demoWorkspace });
          const entry = { ...resolution.app, thumb: DEMO_GALLERY_COVER, coverSource: draft.cover ? "custom" as const : (resolution.target?.coverSource ?? "generated" as const) };
          const { app, list } = upsertGalleryApp(demoGalleryApps, entry);
          demoGalleryApps = list;
          emit({ type: "gallery.apps", apps: demoGalleryApps });
          emit({ type: "gallery.notice", kind: "ok", message: `${resolution.created ? "已发布新作品" : "已更新作品"}「${app.title}」` });
          break;
        }
        case "gallery.remove": {
          demoGalleryApps = demoGalleryApps.filter((item) => item.id !== command.id);
          emit({ type: "gallery.apps", apps: demoGalleryApps });
          break;
        }
        case "gallery.update": {
          demoGalleryApps = sortGalleryApps(demoGalleryApps.map((item) => {
            if (item.id !== command.id) return item;
            const merged = normalizeGalleryApp({ ...item, ...command.patch, id: item.id, kind: item.kind, workspace: item.workspace, entry: item.entry, createdAt: item.createdAt, updatedAt: Date.now() });
            return merged ?? item;
          }));
          emit({ type: "gallery.apps", apps: demoGalleryApps });
          break;
        }
        case "gallery.run": {
          demoGalleryApps = demoGalleryApps.map((item) => (item.id === command.id ? { ...item, lastRunAt: Date.now() } : item));
          emit({ type: "gallery.apps", apps: demoGalleryApps });
          break;
        }
        case "checkpoint.rollback": {
          // 演示：逐目标报告恢复完成（带调用 id 供渲染端标记已回滚），模拟主进程推送。
          const results = command.targets.map((target) => ({ relativePath: target.relativePath, action: "restored" as const, toolCallIds: target.toolCallIds }));
          emit({ type: "checkpoint-result", sessionId: command.sessionId ?? demoSnapshot.sessionId ?? "demo", results, message: `已回滚：恢复 ${results.length} 个文件` });
          break;
        }
        case "usage.stats.request": {
          // 演示：静态样例聚合（近几天的用量曲线 + 两个模型 + 会话列表），模拟 utility 推送。
          emit({ type: "usage-stats-result", stats: demoUsageStats(command.agentId) });
          break;
        }
        case "session.rename":
          updateSnapshot({ sessions: demoSnapshot.sessions.map((item) => item.path === command.path ? { ...item, title: command.title } : item) });
          break;
        case "session.pin":
          updateSnapshot({ sessions: demoSnapshot.sessions.map((item) => item.path === command.path ? { ...item, pinned: command.pinned || undefined } : item) });
          break;
        case "session.delete":
          updateSnapshot({ sessions: demoSnapshot.sessions.filter((item) => item.path !== command.path) });
          break;
        case "session.deleteMany": {
          // 批量硬删：不伪造成功，删掉当前活动会话时补一个空白会话继续可用。
          const keys = new Set(command.paths.map(demoWorkspaceKey));
          const activePath = demoSnapshot.sessions.find((item) => item.id === demoSnapshot.sessionId)?.path;
          const removedActive = activePath !== undefined && keys.has(demoWorkspaceKey(activePath));
          const remaining = demoSnapshot.sessions.filter((item) => !keys.has(demoWorkspaceKey(item.path)));
          if (removedActive) {
            const agent = demoSettings.agents.find((item) => item.id === demoSnapshot.agentId) ?? activeDemoAgent();
            const workspace = demoSnapshot.workspace ?? demoDefaultPath();
            const summary: RuntimeSnapshot["sessions"][number] = {
              id: "new-demo-session",
              path: "new-demo-session.jsonl",
              workspace,
              agentId: agent.id,
              title: "新话题",
              modifiedAt: Date.now(),
              messageCount: 0
            };
            resetDemoContext(0);
            updateSnapshot({ sessions: [summary, ...remaining], sessionId: summary.id, messages: [], executions: [], contextUsage: demoContextUsage(), planMode: false });
          } else {
            updateSnapshot({ sessions: remaining });
          }
          break;
        }
        case "session.search": {
          const hits = demoSearchSessions(command.query);
          emit({ type: "session.search-result", requestId: command.requestId, hits, scanned: demoSnapshot.sessions.length, total: demoSnapshot.sessions.length, done: true });
          break;
        }
        case "session.compact": {
          const timestamp = Date.now();
          updateSnapshot({
            busy: true,
            status: "CA 正在压缩上下文",
            messages: [...demoSnapshot.messages, { id: `demo-compact-command-${timestamp}`, role: "user", control: "compact", timestamp, blocks: [{ type: "text", text: command.instructions ? `/compact ${command.instructions}` : "/compact" }] }]
          });
          setTimeout(() => {
            demoContextTokens = null;
            updateSnapshot({
              busy: false,
              status: "就绪",
              contextUsage: demoContextUsage(),
              messages: [...demoSnapshot.messages, { id: `demo-compacted-${Date.now()}`, role: "assistant", control: "compact", timestamp: Date.now(), blocks: [{ type: "text", text: "已压缩上下文。" }] }]
            });
          }, 80);
          break;
        }
        case "session.prompt": {
          sendDemoPrompt(command.text);
          break;
        }
        case "session.invoke": {
          updateSnapshot({
            messages: [...demoSnapshot.messages, { id: `user-${Date.now()}`, role: "user", timestamp: Date.now(), invocations: command.invocations, blocks: command.text ? [{ type: "text", text: command.text }] : [] }]
          });
          break;
        }
        case "session.regenerate": {
          const targetIndex = demoSnapshot.messages.findIndex((message) => message.role === "user" && (command.timestamp === undefined || message.timestamp === command.timestamp));
          const editedTimestamp = Date.now();
          const editedMessages = [
            ...(targetIndex >= 0 ? demoSnapshot.messages.slice(0, targetIndex) : demoSnapshot.messages),
            { id: `demo-edited-${editedTimestamp}`, role: "user" as const, timestamp: editedTimestamp, invocations: command.invocations?.length ? command.invocations : undefined, blocks: command.text ? [{ type: "text" as const, text: command.text }] : [] }
          ];
          updateSnapshot({
            busy: true,
            status: "CA 正在重新生成",
            messages: editedMessages
          });
          setTimeout(() => {
            growDemoContext(command.text ?? "");
            updateSnapshot({
              busy: false,
              status: "就绪",
              contextUsage: demoContextUsage(),
              messages: [...demoSnapshot.messages, { id: `demo-regenerated-${Date.now()}`, role: "assistant", timestamp: Date.now(), blocks: [{ type: "text", text: `已重新生成：${command.text}` }] }]
            });
          }, 80);
          break;
        }
        case "session.abort": {
          updateSnapshot({ busy: false, status: "就绪", queuedMessages: [] });
          break;
        }
        case "session.killExecution": {
          updateSnapshot({ executions: demoSnapshot.executions.map((item) => item.id === command.executionId && item.status === "running" ? { ...item, status: "aborted" as const, completedAt: Date.now(), output: "（演示）用户在任务面板停止了该命令。" } : item) });
          break;
        }
        case "session.queue.add": {
          const text = command.invocations?.length
            ? `${command.invocations.map((item) => item.kind === "skill" ? `【Skill：${item.name}】` : `【命令：/${item.name}】`).join("")}${command.text}`
            : command.text;
          if (command.requestId && !demoSnapshot.busy) {
            sendDemoPrompt(text);
          } else {
            const followUpCount = demoSnapshot.queuedMessages.filter((item) => item.kind === "followUp").length;
            const imageCount = (command.attachments ?? []).filter((item) => item.kind === "image").length;
            updateSnapshot({ queuedMessages: [...demoSnapshot.queuedMessages, { kind: "followUp", index: followUpCount, text, ...(imageCount > 0 ? { imageCount } : {}) }] });
          }
          if (command.requestId) emit({ type: "session.queue-result", requestId: command.requestId, sessionId: command.sessionId, ok: true });
          break;
        }
        case "session.queue.sendNow": {
          const target = demoSnapshot.queuedMessages.find((item) => item.kind === command.kind && item.index === command.index);
          if (!target || target.text !== command.text) break;
          const rest = demoSnapshot.queuedMessages.filter((item) => item !== target);
          updateSnapshot({ queuedMessages: reindexDemoQueue([{ ...target, kind: "steering" }, ...rest]) });
          break;
        }
        case "session.queue.remove": {
          const target = demoSnapshot.queuedMessages.find((item) => item.kind === command.kind && item.index === command.index);
          if (!target || target.text !== command.text) break;
          updateSnapshot({ queuedMessages: reindexDemoQueue(demoSnapshot.queuedMessages.filter((item) => item !== target)) });
          break;
        }
        case "permission.resolve": {
          const decision: PermissionDecision = command.decision;
          if (decision === "deny") emit({ type: "log", level: "warn", message: "已拒绝演示工具请求" });
          break;
        }
        case "question.resolve": {
          // 纯浏览器演示没有真实提问推送；静默接受（含 handoffOption 流程携带的 model 字段，不解析也不报错）。
          break;
        }
        case "provider.save":
          demoSettings.providers = demoSettings.providers.some((provider) => provider.id === command.provider.id)
            ? demoSettings.providers.map((provider) => provider.id === command.provider.id ? { ...command.provider, keyConfigured: Boolean(command.apiKey) || provider.keyConfigured } : provider)
            : [...demoSettings.providers, { ...command.provider, keyConfigured: Boolean(command.apiKey) }];
          updateSnapshot({ model: { provider: command.provider.id, id: command.provider.models[0]?.id ?? "" } });
          break;
        case "provider.delete":
          demoSettings.providers = demoSettings.providers.filter((provider) => provider.id !== command.providerId);
          break;
        case "provider.models.save":
          demoSettings.providers = demoSettings.providers.some((provider) => provider.id === command.provider.id)
            ? demoSettings.providers.map((provider) => provider.id === command.provider.id ? command.provider : provider)
            : [...demoSettings.providers, command.provider];
          break;
        case "provider.models.fetch":
          emit({
            type: "custom-models",
            providerId: command.providerId,
            models: [
              { id: "gpt-4o-mini", name: "GPT-4o mini", imageInput: true, enabled: false },
              { id: "gpt-4.1", name: "GPT-4.1", imageInput: true, enabled: false }
            ]
          });
          break;
        case "provider.models.refresh":
          emit({ type: "models-refreshed", providerId: command.providerId });
          break;
        case "vision.save":
          demoSettings.vision = { ...command.vision };
          break;
        // Codex CLI 接入：demo 里只做配置往返（真实进程在 Electron 主进程拉起）。
        case "codex.settings.save":
          demoSettings.codex = { ...command.codex };
          emit({ type: "settings", settings: structuredClone(demoSettings) });
          break;
        // 浏览器演示环境没有子进程，也就没有 Codex app-server 可握手。
        // 如实回「演示环境不做真实探测」而**不假装成功**（与 jev.test 同口径）。
        case "codex.connection.test":
          emit({
            type: "codex-test-result",
            requestId: command.requestId,
            ok: false,
            state: "spawn-failed",
            access: command.codex?.access ?? demoSettings.codex?.access ?? "read-only",
            message: "演示环境不会拉起真实的 Codex 进程：请在桌面应用里测试连接。"
          });
          break;
        // Antigravity CLI 接入：demo 里只做配置往返，连接测试如实拒绝（不假装成功）。
        case "antigravity.settings.save":
          demoSettings.antigravity = { ...command.antigravity };
          emit({ type: "settings", settings: structuredClone(demoSettings) });
          break;
        case "antigravity.connection.test":
          emit({
            type: "antigravity-test-result",
            requestId: command.requestId,
            ok: false,
            state: "spawn-failed",
            access: command.antigravity?.access ?? demoSettings.antigravity?.access ?? "read-only",
            message: "演示环境不会拉起真实的 Antigravity CLI 进程：请在桌面应用里测试连接。"
          });
          break;
        // Jev（TypeSafe）通路：demo 只做配置往返（真实 HTTP 在主进程，demo 里没有）。
        case "jev.save":
          demoSettings.jev = { ...command.jev };
          if (command.apiKey && command.apiKey.trim()) demoSettings.jevKeyConfigured = true;
          break;
        case "jev.clearKey":
          demoSettings.jevKeyConfigured = false;
          break;
        // demo 里没有真实的 TypeSafe 请求，所以只能报「演示环境不做真实探测」而不假装成功——
        // 假装成功会让演示环境误导用户（以为配好了）。与 gallery 的「服务型无命令时诚实降级」同一口径。
        case "jev.test":
          emit({ type: "jev-test-result", ok: false, message: "演示环境不会发起真实的 TypeSafe 请求：请在桌面应用里测试连接。" });
          break;
        case "resources.reload":
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        // Skill 详情：浏览器演示环境没有文件系统，用一条示例 SKILL.md + 示例附件把
        // 页面形态演示出来（不伪造“真实路径”，路径字段留空）。
        case "skill.inspect": {
          const skill = demoResources.skills.find((item) => item.id === command.id);
          emit({
            type: "skill-detail",
            detail: skill
              ? {
                  id: skill.id,
                  filePath: "",
                  content: `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n# ${skill.name}\n\n${skill.description}\n\n## 何时使用\n\n当用户提出与此能力相关的请求时使用。\n\n## 步骤\n\n1. 先读相关文件，理清现有做法。\n2. 执行并验证结果。\n3. 把结论写回记录。\n`,
                  files: [
                    { path: "references/notes.md", size: 2048 },
                    { path: "scripts/run.py", size: 5120 }
                  ]
                }
              : { id: command.id, filePath: "", content: "", files: [], error: "演示环境里找不到该 Skill" }
          });
          break;
        }
        case "skill.inspect-file": {
          emit({
            type: "skill-file-preview",
            preview: {
              id: command.id,
              path: command.path,
              content: command.path.endsWith(".md")
                ? `# ${command.path}\n\n这是演示环境下的示例附件内容。`
                : `# ${command.path}\nprint("demo preview")\n`
            }
          });
          break;
        }
        case "skill.reveal":
        case "skill.fork":
        case "skill.delete":
          throw new Error("演示环境没有本地文件系统，请在桌面应用中操作 Skill 目录");
        case "skill.usage.request":
        case "skill.usage.backfill":
        case "skill.usage.clear": {
          const cleared = command.type === "skill.usage.clear";
          const now = Date.now();
          const demoItems = demoResources.skills.map((skill, index) => {
            const total = cleared ? 0 : index === 0 ? 14 : index === 1 ? 6 : 0;
            const manual = cleared ? 0 : index === 0 ? 5 : index === 1 ? 6 : 0;
            const auto = cleared ? 0 : index === 0 ? 8 : 0;
            const automation = cleared ? 0 : index === 0 ? 1 : 0;
            const prefixChars = skill.enabled && !skill.disableModelInvocation ? skill.name.length + skill.description.length + 24 : 0;
            return {
              slug: skill.slug ?? skill.name,
              name: skill.name,
              skillId: skill.id,
              scope: skill.scope,
              source: skill.source,
              installed: true,
              enabled: skill.enabled,
              disableModelInvocation: skill.disableModelInvocation,
              prefixChars,
              total,
              manual,
              auto,
              automation,
              allTimeTotal: total,
              ...(total > 0 ? { lastAt: now - index * 3600_000, firstAt: now - 7 * 86400_000 } : {})
            };
          });
          const enabledItems = demoItems.filter((item) => item.enabled);
          const dormant = enabledItems.filter((item) => item.total === 0 && !item.disableModelInvocation);
          emit({
            type: "skill-usage-result",
            stats: {
              days: command.days ?? 30,
              ...(command.agentId ? { agentId: command.agentId } : {}),
              totalCalls: demoItems.reduce((sum, item) => sum + item.total, 0),
              manualCalls: demoItems.reduce((sum, item) => sum + item.manual, 0),
              autoCalls: demoItems.reduce((sum, item) => sum + item.auto, 0),
              automationCalls: demoItems.reduce((sum, item) => sum + item.automation, 0),
              enabledSkillCount: enabledItems.length,
              activeSkillCount: enabledItems.filter((item) => item.total > 0).length,
              dormantSkillCount: dormant.length,
              dormantPrefixChars: dormant.reduce((sum, item) => sum + item.prefixChars, 0),
              totalPrefixChars: enabledItems.reduce((sum, item) => sum + item.prefixChars, 0),
              items: demoItems,
              byDay: [],
              eventCount: demoItems.reduce((sum, item) => sum + item.total, 0),
              backfilled: true,
              generatedAt: now
            }
          });
          break;
        }
        // Skill 商店：浏览器演示环境没有文件系统可写，也没有 Node 侧的网络代理。
        // 如实回「演示环境不支持」，**绝不伪造安装成功**（与 themeImport 同口径）。
        case "skill-store.list":
        case "skill-store.top":
        case "skill-store.categories":
        case "skill-store.detail":
        case "skill-store.install":
        case "skill-store.uninstall":
        case "skill-store.check-updates":
        case "skill-store.diff": {
          const kind =
            command.type === "skill-store.install"
              ? "install"
              : command.type === "skill-store.uninstall"
                ? "uninstall"
                : command.type === "skill-store.detail"
                  ? "detail"
                  : command.type === "skill-store.top"
                    ? "top"
                    : command.type === "skill-store.categories"
                      ? "categories"
                      : command.type === "skill-store.check-updates"
                        ? "check-updates"
                        : command.type === "skill-store.diff"
                          ? "diff"
                          : "list";
          emit({
            type: "skill-store-result",
            result: { kind, source: command.source, requestId: command.requestId, ok: false, error: "演示环境不支持 Skill 商店（需要真实文件系统与本地网络）；请在桌面应用里使用。" } as SkillStoreResult
          });
          break;
        }
        // 内网商店的地址配置在主进程、浏览也在桌面端：演示环境只能如实说「不支持」。
        case "skill-store.source.save":
        case "skill-store.source.clear":
          emit({
            type: "skill-store-result",
            result: { kind: "source", requestId: command.requestId, ok: false, error: "演示环境不支持内网 Skill 商店（需要真实网络与文件系统）；请在桌面应用里使用。" } as SkillStoreResult
          });
          break;
        case "skill-store.source.test":
          emit({
            type: "skill-store-result",
            result: { kind: "source-test", requestId: command.requestId, ok: false, error: "演示环境不会发起真实的内网商店请求；请在桌面应用里测试连接。" } as SkillStoreResult
          });
          break;
        case "gallery.export.preview":
          emit({
            type: "gallery.package-result",
            result: { kind: "export-preview", requestId: command.requestId, ok: false, error: "演示环境不支持打包导出 .catapp 作品包；请在桌面应用里使用。" }
          });
          break;
        case "gallery.export":
          emit({
            type: "gallery.package-result",
            result: { kind: "export", requestId: command.requestId, ok: false, error: "演示环境不支持打包导出 .catapp 作品包；请在桌面应用里使用。" }
          });
          break;
        case "gallery.import.inspect":
          emit({
            type: "gallery.package-result",
            result: { kind: "import-inspect", requestId: command.requestId, ok: false, error: "演示环境不支持导入 .catapp 作品包；请在桌面应用里使用。" }
          });
          break;
        case "gallery.import.commit":
          emit({
            type: "gallery.package-result",
            result: { kind: "import-commit", requestId: command.requestId, ok: false, error: "演示环境不支持导入 .catapp 作品包；请在桌面应用里使用。" }
          });
          break;
        case "gallery.import.cancel":
          break;
        case "gallery.setup.run":
          emit({
            type: "gallery.package-result",
            result: { kind: "setup-run", requestId: command.requestId, ok: false, error: "演示环境不支持自动安装作品依赖；请在桌面应用里使用。", appId: command.appId }
          });
          break;
        case "gallery.fork":
          emit({
            type: "gallery.package-result",
            result: { kind: "fork", requestId: command.requestId, ok: false, error: "演示环境不支持派生作品；请在桌面应用里使用。" }
          });
          break;
        case "gallery-market.source.save":
        case "gallery-market.source.clear":
          emit({
            type: "gallery-market-result",
            result: { kind: "source", requestId: command.requestId, ok: false, error: "演示环境不支持配置作品市场地址；请在桌面应用里使用。" }
          });
          break;
        case "gallery-market.source.test":
          emit({
            type: "gallery-market-result",
            result: { kind: "source-test", requestId: command.requestId, ok: false, error: "演示环境不会发起真实的作品市场请求；请在桌面应用里测试连接。" }
          });
          break;
        case "gallery-market.list":
          emit({
            type: "gallery-market-result",
            result: { kind: "list", requestId: command.requestId, ok: false, error: "演示环境不支持连接作品市场；请在桌面应用里使用。" }
          });
          break;
        case "gallery-market.detail":
          emit({
            type: "gallery-market-result",
            result: { kind: "detail", requestId: command.requestId, ok: false, error: "演示环境不支持查看作品市场详情；请在桌面应用里使用。" }
          });
          break;
        case "gallery-market.prepare-install":
          emit({
            type: "gallery-market-result",
            result: { kind: "prepare-install", requestId: command.requestId, ok: false, slug: command.slug, error: "演示环境不支持从作品市场安装作品；请在桌面应用里使用。" }
          });
          break;
        case "gallery-market.publish":
          emit({
            type: "gallery-market-result",
            result: { kind: "publish", requestId: command.requestId, ok: false, error: "演示环境不支持发布作品到作品市场；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.source.save":
        case "theme-market.source.clear":
          emit({
            type: "theme-market-result",
            result: { kind: "source", requestId: command.requestId, ok: false, error: "演示环境不支持配置主题商店地址；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.source.test":
          emit({
            type: "theme-market-result",
            result: { kind: "source-test", requestId: command.requestId, ok: false, error: "演示环境不支持连接外部主题商店；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.list":
          emit({
            type: "theme-market-result",
            result: { kind: "list", requestId: command.requestId, ok: false, error: "演示环境不支持浏览在线主题商店；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.detail":
          emit({
            type: "theme-market-result",
            result: { kind: "detail", requestId: command.requestId, ok: false, error: "演示环境不支持加载在线主题详情；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.install":
          emit({
            type: "theme-market-result",
            result: { kind: "install", requestId: command.requestId, ok: false, slug: command.slug, error: "演示环境不支持安装在线主题；请在桌面应用里使用。" }
          });
          break;
        case "theme-market.publish-local":
        case "theme-market.upload-package":
          emit({
            type: "theme-market-result",
            result: { kind: "publish", requestId: command.requestId, ok: false, error: "演示环境不支持上传或发布主题；请在桌面应用里使用。" }
          });
          break;
        case "command.save": {
          const draft = command.command;
          const name = draft.name.trim() || "未命名";
          const scope = draft.scope;
          const existing = demoResources.commands.find((entry) => entry.name === name && entry.scope === scope);
          const summary: CommandSummary = { name, description: draft.description?.trim() ?? "", scope, filePath: scope === "project" ? `./.pidesktop-commands/${name}.md` : `~/.pi/agent/pidesktop-commands/${name}.md`, template: draft.template };
          demoResources.commands = existing
            ? demoResources.commands.map((entry) => entry === existing ? summary : entry)
            : [...demoResources.commands.filter((entry) => !(entry.name === name && entry.scope === scope)), summary].sort((left, right) => left.name.localeCompare(right.name));
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "command.delete": {
          demoResources.commands = demoResources.commands.filter((entry) => !(entry.name === command.name && (entry.scope === command.scope || entry.scope === "unknown")));
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "calendar.todo.list":
        case "calendar.todo.create":
        case "calendar.todo.update":
        case "calendar.todo.delete": {
          // 演示环境轻量内存处理，保证 UI 操作不抛未识别命令错误。
          return;
        }
        case "automation.save": {
          const task = command.task;
          const index = demoAutomation.findIndex((item) => item.id === task.id);
          demoAutomation = index >= 0 ? demoAutomation.map((item) => (item.id === task.id ? task : item)) : [...demoAutomation, task];
          emit({ type: "automation", tasks: structuredClone(demoAutomation) });
          break;
        }
        case "automation.delete":
          demoAutomation = demoAutomation.filter((item) => item.id !== command.id);
          emit({ type: "automation", tasks: structuredClone(demoAutomation) });
          break;
        case "automation.toggle":
          demoAutomation = demoAutomation.map((item) => (item.id === command.id ? { ...item, enabled: command.enabled } : item));
          emit({ type: "automation", tasks: structuredClone(demoAutomation) });
          break;
        case "automation.run": {
          // 演示完整生命周期：先推 running（面板置顶运行中条目），短暂延迟后落盘记录 + 终态推送。
          const task = demoAutomation.find((item) => item.id === command.id);
          emit({ type: "automation-run", id: command.id, status: "running", taskName: task?.name ?? "定时任务" });
          setTimeout(() => {
            const runId = `demo-run-${Date.now()}`;
            const agentId = task?.agentId ?? demoSettings.currentAgentId;
            const agentName = demoSettings.agents.find((agent) => agent.id === agentId)?.name ?? agentId;
            const record: AutomationRunRecord = {
              id: runId,
              taskId: command.id,
              taskName: task?.name ?? "定时任务",
              agentId,
              agentName,
              sessionId: `demo-session-${Date.now()}`,
              startedAt: Date.now() - 900,
              durationMs: 900,
              status: "ok",
              trigger: "manual",
              modelId: "claude-sonnet-4-6",
              preview: "演示运行完成：任务已在后台执行（浏览器演示环境不真实调用）。"
            };
            demoAutomationRuns = structuredClone([record, ...demoAutomationRuns]).slice(0, 200);
            emit({ type: "automation-runs", runs: structuredClone(demoAutomationRuns) });
            emit({ type: "automation-run", id: command.id, status: "ok", taskName: record.taskName, runId });
          }, 1200);
          break;
        }
        case "automation.dispatch":
        case "automation.dispatch.batch": {
          const inputs = command.type === "automation.dispatch.batch" ? command.inputs : [command.input];
          const nowTs = Date.now();
          const created = inputs.map((item, idx) => {
            const id = `demo-dispatch-${nowTs}-${idx}`;
            const agentId = item.agentId ?? demoSettings.currentAgentId;
            const agentName = demoSettings.agents.find((agent) => agent.id === agentId)?.name ?? agentId;
            const task: AutomationTask = {
              id,
              name: item.name,
              kind: "dispatch",
              schedule: { kind: "at", scheduledAt: nowTs },
              prompt: item.prompt,
              agentId,
              workspace: item.workspace,
              accessMode: item.accessMode ?? "full",
              ...(item.model ? { model: item.model } : {}),
              ...(item.skillName ? { skillName: item.skillName } : {}),
              ...(item.teamMode ? { teamMode: true } : {}),
              enabled: true,
              createdAt: nowTs
            };
            return { task, agentName };
          });
          demoAutomation = [...created.map((c) => c.task), ...demoAutomation];
          emit({ type: "automation", tasks: structuredClone(demoAutomation) });
          emit({
            type: "automation-queue",
            queue: {
              active: created.slice(0, 2).map(({ task, agentName }) => ({
                taskId: task.id,
                taskName: task.name,
                agentId: task.agentId,
                agentName,
                workspace: task.workspace,
                trigger: "dispatch" as const,
                startedAt: Date.now(),
                attempt: 1,
                maxAttempts: 1,
                ...(task.teamMode ? { teamMode: true } : {}),
                ...(task.skillName ? { skillName: task.skillName } : {})
              })),
              queued: created.slice(2).map(({ task, agentName }) => ({
                taskId: task.id,
                taskName: task.name,
                agentId: task.agentId,
                agentName,
                workspace: task.workspace,
                trigger: "dispatch" as const,
                enqueuedAt: Date.now(),
                waitingFor: "等待并发槽位"
              }))
            }
          });
          setTimeout(() => {
            const finished: AutomationRunRecord[] = created.map(({ task, agentName }, idx) => ({
              id: `demo-run-${Date.now()}-${idx}`,
              taskId: task.id,
              taskName: task.name,
              agentId: task.agentId,
              agentName,
              sessionId: `demo-session-${Date.now()}-${idx}`,
              startedAt: Date.now() - 1200 + idx,
              durationMs: 1200,
              status: "ok",
              trigger: "dispatch",
              workspace: task.workspace,
              modelId: task.model?.id ?? "claude-sonnet-4-6",
              reviewState: "pending",
              changedFiles: [{ path: "docs/check-report.md", status: "added", added: 32, removed: 0 }],
              ...(task.teamMode ? { teamMode: true } : {}),
              preview: `已完成派发任务「${task.name}」：检查通过并汇总交付结果，请验收。`
            }));
            const createdIds = new Set(created.map((c) => c.task.id));
            demoAutomation = demoAutomation.map((item) => (createdIds.has(item.id) ? { ...item, enabled: false, completedAt: Date.now() } : item));
            demoAutomationRuns = structuredClone([...finished, ...demoAutomationRuns]).slice(0, 200);
            emit({ type: "automation", tasks: structuredClone(demoAutomation) });
            emit({ type: "automation-runs", runs: structuredClone(demoAutomationRuns) });
            emit({ type: "automation-queue", queue: { active: [], queued: [] } });
          }, 1400);
          break;
        }
        case "automation.run.review": {
          demoAutomationRuns = demoAutomationRuns.map((run) =>
            run.id === command.runId ? { ...run, reviewState: command.reviewState, reviewedAt: Date.now() } : run
          );
          emit({ type: "automation-runs", runs: structuredClone(demoAutomationRuns) });
          break;
        }
        case "automation.run.reject": {
          const source = demoAutomationRuns.find((run) => run.id === command.runId);
          if (!source) break;
          const nextRound = (source.round ?? 1) + 1;
          const reworkTaskId = `rework:${source.id}:${nextRound}`;
          demoAutomationRuns = demoAutomationRuns.map((run) =>
            run.id === command.runId ? { ...run, reviewState: "reworked", reviewedAt: Date.now(), feedback: command.feedback } : run
          );
          emit({ type: "automation-runs", runs: structuredClone(demoAutomationRuns) });
          emit({
            type: "automation-queue",
            queue: {
              active: [{
                taskId: reworkTaskId,
                taskName: source.taskName,
                agentId: source.agentId,
                agentName: source.agentName,
                sessionId: source.sessionId,
                workspace: source.workspace,
                trigger: "manual",
                startedAt: Date.now(),
                attempt: 1,
                maxAttempts: 1,
                round: nextRound,
                feedback: command.feedback,
                ...(source.teamMode ? { teamMode: true } : {})
              }],
              queued: []
            }
          });
          setTimeout(() => {
            const nextRun: AutomationRunRecord = {
              ...source,
              id: `demo-run-rework-${Date.now()}`,
              startedAt: Date.now() - 1000,
              durationMs: 1000,
              status: "ok",
              trigger: "manual",
              reviewState: "pending",
              reviewedAt: undefined,
              round: nextRound,
              feedback: command.feedback,
              error: undefined,
              preview: `已按第 ${nextRound} 轮修改意见「${command.feedback}」在原会话中完成更新并验证通过，请再次验收。`
            };
            demoAutomationRuns = structuredClone([nextRun, ...demoAutomationRuns]).slice(0, 200);
            emit({ type: "automation-runs", runs: structuredClone(demoAutomationRuns) });
            emit({ type: "automation-queue", queue: { active: [], queued: [] } });
          }, 1600);
          break;
        }
        case "automation.config.save": {
          emit({ type: "automation-config", config: { maxConcurrent: command.config.maxConcurrent ?? 2, defaultTimeoutMinutes: command.config.defaultTimeoutMinutes ?? 30 } });
          break;
        }
        case "automation.queue.cancel": {
          emit({ type: "automation-queue", queue: { active: [], queued: [] } });
          break;
        }
        case "automation.run.transcript": {
          const key = command.runId ?? command.sessionId ?? "";
          const run = command.runId ? demoAutomationRuns.find((item) => item.id === command.runId) : undefined;
          if (run && run.status === "skipped") {
            emit({ type: "automation.run.transcript-error", key, message: run.skipReason ?? "本轮未运行。" });
            break;
          }
          const task = run ? demoAutomation.find((item) => item.id === run.taskId) : undefined;
          emit({
            type: "automation.run.transcript-result",
            key,
            live: false,
            messages: [
              { id: `${key}-u`, role: "user", timestamp: (run?.startedAt ?? Date.now()) - 1000, blocks: [{ type: "text", text: task?.prompt ?? "执行后台任务" }] },
              { id: `${key}-a`, role: "assistant", timestamp: run?.startedAt ?? Date.now(), blocks: [{ type: "text", text: run?.error ? `执行失败：${run.error}` : (run?.preview ?? "任务已完成。") }] }
            ]
          });
          break;
        }
        case "automation.run.open": {
          // 演示「查看会话/切换角色查看」：跨角色先切角色再打开对应会话。
          const run = demoAutomationRuns.find((item) => item.id === command.runId);
          if (!run) break;
          if (run.agentId !== demoSettings.currentAgentId) {
            demoSettings.currentAgentId = run.agentId;
            resetDemoContext(0);
            updateSnapshot({ agentId: run.agentId, agentName: run.agentName, sessionId: run.sessionId, messages: [], executions: [], contextUsage: demoContextUsage(), planMode: false });
            applyDemoAgentSkillOverrides();
            emit({ type: "resources", resources: structuredClone(demoResources) });
          } else {
            resetDemoContext(2_600);
            updateSnapshot({ sessionId: run.sessionId, messages: [], executions: [], contextUsage: demoContextUsage(), planMode: false });
          }
          break;
        }
        case "subagent.save": {
          // 与主进程同口径：内置档只读；其余按 scope 落位（演示环境只更新内存镜像）。
          if (command.subagent.scope === "bundled") throw new Error("内置子智能体不可修改（只能在列表里选择执行模型与思考等级）");
          demoResources.subagents = [...demoResources.subagents.filter((item) => item.id !== command.subagent.id), structuredClone(command.subagent)];
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "subagent.delete": {
          if (command.scope === "bundled") throw new Error("内置子智能体不可删除");
          demoResources.subagents = demoResources.subagents.filter((item) => !(item.id === command.id && item.scope === command.scope));
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "subagent.model": {
          const entry = demoResources.subagents.find((item) => item.id === command.id);
          if (entry) {
            if (command.model) entry.model = { ...command.model };
            else delete entry.model;
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "subagent.thinking": {
          const entry = demoResources.subagents.find((item) => item.id === command.id);
          if (entry) {
            if (command.thinkingLevel) entry.thinkingLevel = command.thinkingLevel;
            else delete entry.thinkingLevel;
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "subagent.backend": {
          const entry = demoResources.subagents.find((item) => item.id === command.id);
          if (entry) {
            if (command.backend === "codex" || command.backend === "antigravity") entry.backend = command.backend;
            else delete entry.backend;
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "subagent.transcript": {
          // 离线演示：返回固定的委托会话时间线 fixture。
          const now = Date.now();
          const messages: ChatMessage[] = [
            { id: "demo-transcript-1", uuid: "demo-transcript-1", role: "user", timestamp: now - 9_000, blocks: [{ type: "text", text: "审查本次改动并整理风险清单" }] },
            { id: "demo-transcript-2", uuid: "demo-transcript-2", role: "assistant", timestamp: now - 8_700, blocks: [{ type: "tool-call", id: "demo-t1", name: "read", arguments: { path: "src/main/subagent.ts" } }] },
            { id: "demo-transcript-3", uuid: "demo-transcript-3", role: "assistant", timestamp: now - 8_100, blocks: [{ type: "text", text: "已读完 subagent.ts。" }] },
            { id: "demo-transcript-4", uuid: "demo-transcript-4", role: "assistant", timestamp: now - 7_900, blocks: [{ type: "tool-call", id: "demo-t2", name: "grep", arguments: { pattern: "DelegationTracker", path: "src/main" } }] },
            { id: "demo-transcript-5", uuid: "demo-transcript-5", role: "assistant", timestamp: now - 7_000, blocks: [{ type: "tool-call", id: "demo-t3", name: "bash", arguments: { command: "npx vitest run" } }] },
            { id: "demo-transcript-6", uuid: "demo-transcript-6", role: "assistant", timestamp: now - 6_000, blocks: [{ type: "tool-call", id: "demo-t4", name: "write", arguments: { path: "docs/审查报告.md" } }] },
            { id: "demo-transcript-7", uuid: "demo-transcript-7", role: "assistant", timestamp: now - 5_000, blocks: [{ type: "text", text: "审查完成：共 3 处风险，其中 1 处 P1。\n\n**建议修复优先级**：P1 > P2。" }] }
          ];
          const executions: ToolExecution[] = [
            { id: "demo-t1", name: "read", args: { path: "src/main/subagent.ts" }, status: "completed", startedAt: now - 8_700, completedAt: now - 8_200, output: "export class DelegationTracker {\n  private readonly steps: DelegationStep[] = [];\n}" },
            { id: "demo-t2", name: "grep", args: { pattern: "DelegationTracker", path: "src/main" }, status: "completed", startedAt: now - 7_900, completedAt: now - 7_400, output: "src/main/subagent.ts:126: export class DelegationTracker" },
            { id: "demo-t3", name: "bash", args: { command: "npx vitest run" }, status: "completed", startedAt: now - 7_000, completedAt: now - 6_100, output: "Test Files  1 passed (1)\n     Tests  14 passed (14)" },
            { id: "demo-t4", name: "write", args: { path: "docs/审查报告.md", content: "# 审查报告\n\n- P1: 未处理空响应\n" }, status: "completed", startedAt: now - 6_000, completedAt: now - 5_500, output: "Wrote docs/审查报告.md" }
          ];
          emit({ type: "subagent.transcript-result", childSessionId: command.childSessionId, messages, executions });
          break;
        }
        // IM 通道：连接、密钥存储与长连接都在主进程（演示环境没有 Electron API），
        // 如实降级 —— 不伪造「已连接」，也不假装保存成功。
        case "im.channel.save":
          // 演示环境没有主进程的安全存储与长连接：如实回一条失败回执（面板会内联显示），
          // 不再假装「已保存」。
          emit({ type: "im.save-result", requestId: command.requestId, ok: false, error: "演示环境不会保存消息通道配置（需要系统加密存储与长连接）；请在桌面应用里使用。" });
          break;
        case "im.channel.delete":
          emit({ type: "log", level: "warn", message: "演示环境不会保存消息通道配置（需要系统加密存储与长连接）；请在桌面应用里使用。" });
          break;
        case "im.channel.test":
          emit({ type: "im.test-result", requestId: command.requestId, ok: false, message: "演示环境不会发起真实通道连接；请在桌面应用里测试。" });
          break;
        case "im.status":
          emit({ type: "im.status", status: { enabled: false, channels: [] } });
          break;
        case "im.session.ensure":
        case "im.prompt":
        case "im.abort":
          // 内部协议（utility → main）：演示环境没有运行时，安静忽略。
          break;
        case "personal.save": {
          demoSettings.personal = normalizePersonalSettings(command.settings);
          emit({ type: "personal.settings", ...(demoSettings.personal ? { personal: demoSettings.personal } : {}) });
          break;
        }
        case "personal.newSession":
          emit({ type: "log", level: "info", message: "演示环境已重置 Personal Agent 主线会话。" });
          break;
        case "personal.focusMain":
          emit({ type: "log", level: "info", message: "演示环境已切回 Personal Agent 主线会话。" });
          break;
        case "personal.intel.get":
        case "personal.intel.reset":
          emit({ type: "personal.intel", workspaces: [] });
          break;
        case "computer.appGrants.get":
        case "computer.appGrants.revoke":
        case "computer.appGrants.clear":
          emit({ type: "computer.appGrants", grants: [] });
          break;
        case "computer.preview.dismiss":
          emit({ type: "computer.preview", kind: "close", sessionId: command.sessionId, hwnd: command.hwnd });
          break;
        case "computer.preview.focus":
          break;
        case "memory.overview": {
          emit({ type: "memory.overview", overview: { libraries: [], at: Date.now() } });
          break;
        }
        case "memory.export": {
          emit({ type: "memory.export-result", markdown: "# 演示记忆库\n\n（暂无条目）\n", libraryName: "演示库" });
          break;
        }
        case "memory.organize.status": {
          emit({ type: "memory.organize-status", status: { running: false, recentBatches: [] } });
          break;
        }
        case "memory.organize.run": {
          emit({
            type: "memory.organize-status",
            status: {
              running: false,
              lastRunAt: Date.now(),
              lastNotice: { at: Date.now(), ok: true, text: "演示模式下暂无需要整理的记忆条目" },
              recentBatches: []
            }
          });
          break;
        }
        case "memory.organize.undo": {
          emit({
            type: "memory.organize-status",
            status: {
              running: false,
              lastNotice: { at: Date.now(), ok: false, text: "演示模式下无可撤销整理批次" },
              recentBatches: []
            }
          });
          break;
        }
        case "mcp.server.save": {
          // 与主进程同口径：按 original 迁移作用域、保留停用态。
          const draft = command.server;
          const original = command.original;
          const config = draft.transport === "stdio"
            ? { scope: draft.scope, transport: "stdio" as const, command: draft.command, args: draft.args, env: draft.env }
            : { scope: draft.scope, transport: "http" as const, url: draft.url, auth: draft.auth ?? "none", bearerTokenEnv: draft.bearerTokenEnv, headers: draft.headers };
          const existing = demoResources.mcpServers.find((item) => item.name === draft.name)
            ?? (original ? demoResources.mcpServers.find((item) => item.name === original.name) : undefined);
          if (existing) {
            Object.assign(existing, config, { name: draft.name, status: existing.disabled ? "disabled" as const : "not-connected" as const });
          } else {
            demoResources.mcpServers.push({ name: draft.name, ...config, status: "not-connected", toolCount: 0, disabled: false });
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "mcp.server.delete": {
          demoResources.mcpServers = demoResources.mcpServers.filter((item) => item.name !== command.name);
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "mcp.server.auth": {
          // 离线演示：点「认证」→ 等待浏览器授权 → 2.5s 后完成并连上。
          const server = demoResources.mcpServers.find((item) => item.name === command.name);
          if (server) {
            server.status = "needs-auth";
            server.authState = "pending";
            server.error = undefined;
            emit({ type: "resources", resources: structuredClone(demoResources) });
            setTimeout(() => {
              if (server.authState !== "pending") return;
              server.status = "connected";
              server.authState = "authorized";
              server.toolCount = 4;
              server.tools = [
                { name: "get_file", fullName: "mcp__figma__get_file", active: true },
                { name: "get_node", fullName: "mcp__figma__get_node", active: true },
                { name: "list_comments", fullName: "mcp__figma__list_comments", active: true },
                { name: "export_image", fullName: "mcp__figma__export_image", active: true }
              ];
              emit({ type: "resources", resources: structuredClone(demoResources) });
            }, 2_500);
          }
          break;
        }
        case "mcp.server.auth.clear": {
          const server = demoResources.mcpServers.find((item) => item.name === command.name);
          if (server) {
            server.status = "needs-auth";
            server.authState = "idle";
            server.toolCount = 0;
            server.tools = undefined;
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "mcp.server.toggle": {
          const server = demoResources.mcpServers.find((item) => item.name === command.name);
          if (server) {
            server.disabled = !command.enabled;
            server.status = command.enabled ? "not-connected" : "disabled";
            // 停用 = Pi 注销该服务器（工具从注册表移除）；重新启用要等连接后才有清单。
            server.tools = command.enabled ? server.tools : undefined;
            server.toolCount = command.enabled ? server.toolCount : 0;
          }
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "hooks.save": {
          const draft = command.hook;
          const preview = draft.action.kind === "command"
            ? draft.action.command
            : draft.action.kind === "http"
              ? draft.action.url
              : draft.action.kind === "block"
                ? `拦截 ${draft.action.deny.length} 条规则`
                : draft.action.title || "桌面通知";
          demoResources.hooks = [
            ...demoResources.hooks.filter((item) => !(item.name === draft.name && item.scope === draft.scope)),
            {
              name: draft.name,
              event: draft.event,
              ...(draft.matcher ? { matcher: draft.matcher } : {}),
              actionKind: draft.action.kind,
              action: structuredClone(draft.action),
              actionPreview: preview,
              blocking: draft.action.kind === "block" || (draft.action.kind === "command" && draft.action.blocking === true),
              scope: draft.scope,
              ...(draft.scope === "project" ? { trust: "trusted" as const } : {}),
              enabled: true
            }
          ];
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "hooks.toggle": {
          const hook = demoResources.hooks.find((item) => item.name === command.name && item.scope === command.scope);
          if (hook) hook.enabled = command.enabled;
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "hooks.trust": {
          const hook = demoResources.hooks.find((item) => item.name === command.name && item.scope === command.scope);
          if (hook?.scope === "project") hook.trust = command.trusted ? "trusted" : "pending";
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "hooks.delete": {
          demoResources.hooks = demoResources.hooks.filter((item) => !(item.name === command.name && item.scope === command.scope));
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        }
        case "hooks.settings":
          demoSettings.hooks = { ...command.hooks };
          demoResources.hooksEnabled = command.hooks.enabled;
          emit({ type: "resources", resources: structuredClone(demoResources) });
          break;
        case "hooks.run": {
          const hook = demoResources.hooks.find((item) => item.name === command.name && item.scope === command.scope);
          emit({ type: "hook-run", name: command.name, scope: command.scope, event: hook?.event ?? "agent_end", ok: true, detail: "演示环境不会执行钩子动作", durationMs: 0, source: "test", at: Date.now() });
          break;
        }
      }
    },
    onWindowState(_listener) {
      return () => undefined;
    },
    onRuntimeMessage(listener) {
      listeners.add(listener);
      // 作品清单：订阅即补一帧（模拟真实运行时 initialize 的首次推送）。
      queueMicrotask(() => listener({ type: "gallery.apps", apps: demoGalleryApps }));
      return () => listeners.delete(listener);
    },
    onBrowserPreviewState(_tabId: string, listener?: (state: BrowserPreviewState) => void) {
      const l = listener ?? (() => {});
      browserPreviewListeners.add(l);
      return () => browserPreviewListeners.delete(l);
    },
    onBrowserTabsChanged(_listener: (event: BrowserTabsEvent) => void) {
      // 浏览器演示环境没有原生标签页生命周期。
      return () => {};
    },
    onBrowserElementPicked(_listener: (pick: BrowserElementPick) => void) {
      // 浏览器演示环境没有原生页面可点选。
      return () => {};
    },
    onBrowserTextSelected(_listener: (selection: BrowserTextSelection) => void) {
      return () => {};
    },
    onTerminalData(terminalId: string, listener: (event: TerminalEventData) => void) {
      const listeners = terminalListeners.get(terminalId) ?? new Set();
      terminalListeners.set(terminalId, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) terminalListeners.delete(terminalId);
      };
    },
    onSshData(terminalId: string, listener: (event: SshEventData) => void) {
      const listeners = sshDataListeners.get(terminalId) ?? new Set();
      sshDataListeners.set(terminalId, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) sshDataListeners.delete(terminalId);
      };
    },
    onSshReveal(listener: (event: SshRevealEvent) => void) {
      sshRevealListeners.add(listener);
      return () => {
        sshRevealListeners.delete(listener);
      };
    },
    onSshHostsChanged(listener: () => void) {
      sshHostsChangedListeners.add(listener);
      return () => {
        sshHostsChangedListeners.delete(listener);
      };
    },
    onSshTriageChanged(): () => void {
      return () => {};
    },
    // demo 模式没有批量执行（主进程不存在）：状态栏读到空清单后自然不渲染。
    onSshBatchProgress(): () => void {
      return () => {};
    }
  };
}
