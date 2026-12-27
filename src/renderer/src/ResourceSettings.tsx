import { AlertTriangle, BarChart3, Copy, Download, File, FileCode2, FileText, FolderOpen, Image as ImageIcon, KeyRound, Paperclip, Pencil, Plus, Puzzle, RefreshCw, Search, Server, Sparkles, Trash2, Wrench, X, Zap } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { resourceScopeLabels, skillScopeLabel } from "../../shared/locale";
import { findGroupForWorkspace } from "../../shared/workspace-groups";
import type { CommandDraft, CommandSummary, McpServerConfigDraft, McpServerStatus, McpServerSummary, ResourceCatalog, RuntimeCommand, SkillStoreInstallSummary, SkillStoreSource, SkillStoreUpdateItem, SkillSummary, SkillUsageEntry } from "../../shared/protocol";
import { MarkdownPreviewContent } from "./components/RichContent";
import { newStoreRequestId } from "./components/SkillStoreBrowser";
import { SkillUsageBoard } from "./components/SkillUsageBoard";
import { formatLastUsed } from "./lib/usage-format";
import { clearSkillDetails, useDesktopStore } from "./store";

/**
 * 资源设置三页（MCP Server / Skill / 自定义命令）。
 *
 * 2026-11-23：原「技能与工具」一个 tab 把三类资源混在一条滚动里（三张卡片纵向
 * 堆叠），与「模型服务 / Agent 角色 / 消息通道」的两段式不一致。按用户口径拆成
 * 三个顶层设置菜单，每页都是「左栏逐条列表 + 右栏编辑/详情」：
 *
 * ① 左栏 `.resource-split-rail`：搜索框 + 列表（`.resource-split-rail-item`，
 *    选中态 `.active`）+ 底部新建；滚动只在 rail-list 里；
 * ② 右栏 `.resource-split-detail`：固定标题条 + 可滚动 `.resource-split-detail-body`，
 *    选中条目的完整操作（启用 / 认证 / 工具暴露 / 编辑 / 删除）与新建·编辑表单都在这里；
 * ③ 三页共用 `data-pane="resource-settings"`，不新增主题钩子；沿用既有
 *    `data-control`（resource-reload / mcp-add / mcp-save / command-add / command-save）
 *    与 `.resource-item` / `.resource-toggle` / `.mcp-config-form` 类名，MCP 表单的
 *    命令载荷回归网（ResourceSettings.test.tsx）因此无需改动断言。
 *
 * 数据流与旧实现逐字节一致：resources.reload / mcp.server.* / skill.toggle /
 * command.* 的命令名与载荷不变；本组页面仍是「即改即发」（无整页保存底栏）。
 * `ResourceSettings` 作为 `McpSettings` 的兼容别名保留，供既有调用点与测试引用。
 *
 * 2026-11-24 Skill 页重排（用户口径：左栏去掉 `/skill:` 前缀、右栏要能看到
 * SKILL.md 正文与附件清单、整页太挤）：左栏只显示 name，徽标从「已启用」
 * （全列表同值，纯噪声）换成作用域；右栏改成「标题条（启用开关常驻）+ 概览 +
 * SKILL.md（预览/源码）+ 附件清单 + 折叠的资源规则」。正文与附件不进
 * ResourceCatalog（高频推送），选中时经 `skill.inspect` 按需读取、`skill-detail`
 * 回推，失败同路带回 error。
 */

interface ResourcePageProps {
  resources: ResourceCatalog;
}

/** 三页共用的命令执行器：本地 busy + 会话 busy 合并，错误就地显示。 */
function useResourceRunner(errorText: string): {
  run(command: RuntimeCommand): Promise<boolean>;
  controlsBusy: boolean;
  localError?: string;
  fail(error: unknown): void;
} {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const runtimeBusy = useDesktopStore((state) => state.snapshot.busy);
  const controlsBusy = busy || runtimeBusy;

  async function run(command: RuntimeCommand): Promise<boolean> {
    setBusy(true);
    setLocalError(undefined);
    try {
      await window.piDesktop.send(command);
      return true;
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : errorText);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** 表单本地校验错误（不经命令回执）也显示在右栏顶部，不静默吞掉。 */
  function fail(error: unknown): void {
    setLocalError(error instanceof Error ? error.message : errorText);
  }

  return { run, controlsBusy, localError, fail };
}

interface SplitPageProps {
  title: string;
  description: string;
  count: number;
  controlsBusy: boolean;
  localError?: string;
  onReload(): void;
  query: string;
  onQuery(value: string): void;
  searchPlaceholder: string;
  railEmpty: string;
  /** 左栏顶部可选固定槽位（如 Skill 页的「调用统计与健康度」入口与排序/筛选栏）。 */
  railTop?: ReactNode;
  railItems: ReactNode[];
  newLabel?: string;
  newControl?: string;
  onNew?(): void;
  detailTitle: string;
  detailSubtitle: string;
  /** 标题条右侧的常驻操作（Skill 页的启用开关）：不随正文滚走。 */
  detailActions?: ReactNode;
  detail: ReactNode;
}

/** 两段式骨架：页头（标题 + 重载）+ 左栏列表 + 右栏固定标题条与可滚动正文。 */
function SplitPage({
  title, description, count, controlsBusy, localError, onReload,
  query, onQuery, searchPlaceholder, railEmpty, railTop, railItems,
  newLabel, newControl, onNew, detailTitle, detailSubtitle, detailActions, detail
}: SplitPageProps): ReactNode {
  return (
    <div className="resource-page resource-split-page" data-pane="resource-settings">
      <header className="resource-page-head">
        <span className="resource-page-title">
          <strong>{title}</strong>
          <small>{description}</small>
        </span>
        <span className="resource-page-actions">
          <button className="secondary-button compact-button" type="button" data-control="resource-reload" disabled={controlsBusy} onClick={onReload}><RefreshCw size={13} className={controlsBusy ? "spinning" : undefined} />重载资源</button>
        </span>
      </header>
      <div className="resource-split-layout">
        <aside className="resource-split-rail" aria-label={`${title}列表`}>
          <div className="resource-split-rail-head"><strong>{title}</strong><span>{count}</span></div>
          {railTop}
          <div className="resource-split-rail-search">
            <Search size={13} />
            <input value={query} placeholder={searchPlaceholder} aria-label={`搜索${title}`} onChange={(event) => onQuery(event.target.value)} />
          </div>
          <div className="resource-split-rail-list">
            {railItems.length === 0
              ? <p className="resource-split-rail-empty">{query.trim() ? `没有匹配「${query.trim()}」的${title}` : railEmpty}</p>
              : railItems}
          </div>
          {onNew && newLabel && <button className="resource-split-rail-new" type="button" data-control={newControl} disabled={controlsBusy} onClick={onNew}><Plus size={13} />{newLabel}</button>}
        </aside>
        <section className="resource-split-detail" aria-label={`${title}详情`}>
          <header className="resource-split-detail-bar">
            <span className="resource-split-detail-title"><strong>{detailTitle}</strong><small>{detailSubtitle}</small></span>
            {detailActions}
          </header>
          <div className="resource-split-detail-body">
            {localError && <p className="form-error resource-error">{localError}</p>}
            {detail}
          </div>
        </section>
      </div>
    </div>
  );
}

interface SplitRailItemProps {
  icon: ReactNode;
  title: string;
  subtitle: string;
  active: boolean;
  badge?: ReactNode;
  /** 停用条目的压暗态（不改变选中态，只在视觉上区分）。 */
  muted?: boolean;
  onClick(): void;
}

function SplitRailItem({ icon, title, subtitle, active, badge, muted, onClick }: SplitRailItemProps): ReactNode {
  return (
    <button type="button" className={["resource-split-rail-item", active && "active", muted && "is-muted"].filter(Boolean).join(" ")} onClick={onClick}>
      <span className="resource-split-rail-icon">{icon}</span>
      <span className="resource-split-rail-copy"><strong>{title}</strong><small>{subtitle}</small></span>
      {badge}
    </button>
  );
}

/** MCP Server 状态徽标文案。 */
const mcpStatusLabels: Record<McpServerStatus, string> = {
  connected: "已连接",
  cached: "有缓存",
  failed: "连接失败",
  "needs-auth": "需要认证",
  "not-connected": "未连接",
  disabled: "已停用"
};

/**
 * OAuth 高级选项的表单态（全字符串：输入框友好；提交时转成 McpOAuthAdvanced，
 * 空字段丢弃、callbackPort 转数字，校验口径以主进程的 normalizeMcpOAuth 为准）。
 */
interface McpOauthFormState {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  callbackPort: string;
  scope: string;
  clientName: string;
  clientRegistration: "" | "dcr" | "cimd";
  authServerMetadataUrl: string;
}

const EMPTY_MCP_OAUTH: McpOauthFormState = {
  clientId: "",
  clientSecret: "",
  callbackUrl: "",
  callbackPort: "",
  scope: "",
  clientName: "",
  clientRegistration: "",
  authServerMetadataUrl: ""
};

/* ============================================================================
   MCP Server 页
   ========================================================================== */

export function McpSettings({ resources }: ResourcePageProps): ReactNode {
  const { run, controlsBusy, localError, fail } = useResourceRunner("MCP Server 配置无效");
  const [query, setQuery] = useState("");
  const [selectedName, setSelectedName] = useState<string>();
  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<{ name: string; scope: McpServerConfigDraft["scope"] }>();
  const [mcpName, setMcpName] = useState("");
  const [mcpScope, setMcpScope] = useState<McpServerConfigDraft["scope"]>("project");
  const [mcpTransport, setMcpTransport] = useState<McpServerConfigDraft["transport"]>("stdio");
  const [mcpCommand, setMcpCommand] = useState("npx");
  const [mcpArgs, setMcpArgs] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpAuth, setMcpAuth] = useState<NonNullable<McpServerConfigDraft["auth"]>>("none");
  const [mcpBearerTokenEnv, setMcpBearerTokenEnv] = useState("");
  const [mcpHeaders, setMcpHeaders] = useState("");
  const [mcpEnv, setMcpEnv] = useState("");
  const [mcpTimeout, setMcpTimeout] = useState("");
  const [mcpExposure, setMcpExposure] = useState<NonNullable<McpServerConfigDraft["exposure"]>>("direct");
  const [mcpOauthOpen, setMcpOauthOpen] = useState(false);
  const [mcpOauth, setMcpOauth] = useState<McpOauthFormState>(EMPTY_MCP_OAUTH);

  const activeWorkspace = useDesktopStore((state) => state.snapshot.workspace);
  const workspaceGroups = useDesktopStore((state) => state.snapshot.workspaceGroups);
  const activeGroupMatch = useMemo(() => findGroupForWorkspace(workspaceGroups, activeWorkspace), [workspaceGroups, activeWorkspace]);

  const servers = resources.mcpServers;
  const visibleServers = servers.filter((server) => `${server.name} ${server.url ?? server.command ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  // 未显式选中时默认展示第一条：列表行内操作（工具暴露 / 编辑 / 删除）始终有落点。
  const selected = servers.find((server) => server.name === selectedName) ?? servers[0];

  /** OAuth 高级选项的字段更新助手（一个对象态，避免再开 8 个 useState）。 */
  function setOauthField<K extends keyof McpOauthFormState>(key: K, value: McpOauthFormState[K]): void {
    setMcpOauth((current) => ({ ...current, [key]: value }));
  }

  /** 新增/编辑共用表单：编辑时记下原位置（名称锁定，写入范围可改＝迁移）。 */
  function resetMcpForm(): void {
    setEditingMcp(undefined);
    setMcpName("");
    setMcpScope(activeGroupMatch?.isGroupHome ? "group" : "project");
    setMcpTransport("stdio");
    setMcpCommand("npx");
    setMcpArgs("");
    setMcpUrl("");
    setMcpAuth("none");
    setMcpBearerTokenEnv("");
    setMcpHeaders("");
    setMcpEnv("");
    setMcpTimeout("");
    setMcpExposure("direct");
    setMcpOauth(EMPTY_MCP_OAUTH);
    setMcpOauthOpen(false);
  }

  function openCreate(): void {
    resetMcpForm();
    setMcpFormOpen(true);
  }

  function selectServer(name: string): void {
    setSelectedName(name);
    setMcpFormOpen(false);
  }

  function editMcpServer(server: McpServerSummary): void {
    setSelectedName(server.name);
    setEditingMcp({ name: server.name, scope: server.scope });
    setMcpName(server.name);
    setMcpScope(server.scope);
    setMcpTransport(server.transport);
    setMcpCommand(server.command ?? "npx");
    setMcpArgs((server.args ?? []).join("\n"));
    setMcpEnv(formatKeyValueLines(server.env));
    setMcpUrl(server.url ?? "");
    setMcpAuth(server.auth ?? "none");
    setMcpBearerTokenEnv(server.bearerTokenEnv ?? "");
    setMcpHeaders(formatKeyValueLines(server.headers));
    setMcpTimeout(server.timeout === undefined ? "" : String(server.timeout));
    setMcpExposure(server.exposure ?? "direct");
    setMcpOauth({
      clientId: server.oauth?.clientId ?? "",
      clientSecret: server.oauth?.clientSecret ?? "",
      callbackUrl: server.oauth?.callbackUrl ?? "",
      callbackPort: server.oauth?.callbackPort === undefined ? "" : String(server.oauth.callbackPort),
      scope: server.oauth?.scope ?? "",
      clientName: server.oauth?.clientName ?? "",
      clientRegistration: server.oauth?.clientRegistration ?? "",
      authServerMetadataUrl: server.oauth?.authServerMetadataUrl ?? ""
    });
    setMcpOauthOpen(Boolean(server.oauth));
    setMcpFormOpen(true);
  }

  async function addMcpServer(event: FormEvent): Promise<void> {
    event.preventDefault();
    try {
      // HTTP 请求头在草稿阶段就解析（非法行要在这里报出来，而不是默默丢掉）。
      const httpHeaders = mcpTransport === "http" ? parseKeyValueLines(mcpHeaders, HEADER_LINES) : undefined;
      const rawTimeout = mcpTimeout.trim();
      const timeout = rawTimeout === "" ? undefined : Number(rawTimeout);
      // OAuth 高级选项：空字段丢弃；callbackPort 只在填写时转数字（校验在主进程口径）。
      const oauth: McpServerConfigDraft["oauth"] = mcpTransport === "http" && mcpAuth !== "bearer-env"
        ? (() => {
            const port = mcpOauth.callbackPort.trim();
            const draft = {
              ...(mcpOauth.clientId.trim() ? { clientId: mcpOauth.clientId.trim() } : {}),
              ...(mcpOauth.clientSecret.trim() ? { clientSecret: mcpOauth.clientSecret.trim() } : {}),
              ...(mcpOauth.callbackUrl.trim() ? { callbackUrl: mcpOauth.callbackUrl.trim() } : {}),
              ...(port ? { callbackPort: Number(port) } : {}),
              ...(mcpOauth.scope.trim() ? { scope: mcpOauth.scope.trim() } : {}),
              ...(mcpOauth.clientName.trim() ? { clientName: mcpOauth.clientName.trim() } : {}),
              ...(mcpOauth.clientRegistration ? { clientRegistration: mcpOauth.clientRegistration } : {}),
              ...(mcpOauth.authServerMetadataUrl.trim() ? { authServerMetadataUrl: mcpOauth.authServerMetadataUrl.trim() } : {})
            };
            return Object.keys(draft).length > 0 ? draft : undefined;
          })()
        : undefined;
      const server: McpServerConfigDraft = {
        name: mcpName.trim(),
        scope: mcpScope,
        transport: mcpTransport,
        exposure: mcpExposure,
        ...(timeout !== undefined ? { timeout } : {}),
        ...(mcpTransport === "stdio"
          ? {
              command: mcpCommand.trim(),
              args: mcpArgs.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean),
              env: parseKeyValueLines(mcpEnv, ENV_VAR_LINES)
            }
          : {
              url: mcpUrl.trim(),
              auth: mcpAuth,
              ...(mcpAuth === "bearer-env" ? { bearerTokenEnv: mcpBearerTokenEnv.trim() } : {}),
              ...(httpHeaders ? { headers: httpHeaders } : {}),
              ...(oauth ? { oauth } : {})
            })
      };
      const success = await run({ type: "mcp.server.save", server, ...(editingMcp ? { original: editingMcp } : {}) });
      if (!success) return;
      setSelectedName(server.name);
      resetMcpForm();
      setMcpFormOpen(false);
    } catch (error) {
      // 解析错误由 run 之外的本地错误态承接（表单校验不进命令回执）。
      fail(error);
    }
  }

  /**
   * 列表内直接切换工具暴露（不用打开编辑表单）：把摘要投影还原成完整草稿再保存。
   * 表单路径要求用户记得点「保存修改」，这里改完即存——避免「改了没生效」的错觉。
   */
  async function saveMcpExposure(server: McpServerSummary, exposure: "direct" | "codemode"): Promise<void> {
    const draft: McpServerConfigDraft = {
      name: server.name,
      scope: server.scope,
      transport: server.transport,
      ...(server.command ? { command: server.command } : {}),
      ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
      ...(server.url ? { url: server.url } : {}),
      ...(server.auth ? { auth: server.auth } : {}),
      ...(server.bearerTokenEnv ? { bearerTokenEnv: server.bearerTokenEnv } : {}),
      ...(server.env ? { env: server.env } : {}),
      ...(server.headers ? { headers: server.headers } : {}),
      ...(server.oauth ? { oauth: server.oauth } : {}),
      ...(server.timeout !== undefined ? { timeout: server.timeout } : {}),
      exposure
    };
    await run({ type: "mcp.server.save", server: draft, original: { name: server.name, scope: server.scope } });
  }

  const railItems = visibleServers.map((server) => (
    <SplitRailItem
      key={server.name}
      icon={<Server size={13} />}
      title={server.name}
      subtitle={`${resourceScopeLabels[server.scope]} · ${mcpStatusLabels[server.status]}`}
      active={!mcpFormOpen && selected?.name === server.name}
      badge={server.disabled ? <em className="resource-split-rail-badge off">停用</em> : <em className="resource-split-rail-badge">{server.toolCount} 工具</em>}
      onClick={() => selectServer(server.name)}
    />
  ));

  const detail = mcpFormOpen
    ? mcpForm()
    : selected
      ? serverDetail(selected)
      : <p className="resource-empty">还没有 MCP Server。点左下「添加 MCP」新建，或把配置写入 <code>.mcp.json</code> 后重载资源。</p>;

  return (
    <SplitPage
      title="MCP Server"
      description="写入 .mcp.json 或用户全局配置；保存后立即生效（增减服务器无需重建会话）"
      count={servers.length}
      controlsBusy={controlsBusy}
      localError={localError}
      onReload={() => void run({ type: "resources.reload" })}
      query={query}
      onQuery={setQuery}
      searchPlaceholder="搜索服务器名称或地址"
      railEmpty="未发现 MCP Server"
      railItems={railItems}
      newLabel="添加 MCP"
      newControl="mcp-add"
      onNew={() => mcpFormOpen ? setMcpFormOpen(false) : openCreate()}
      detailTitle={mcpFormOpen ? (editingMcp ? `编辑 ${editingMcp.name}` : "添加 MCP Server") : (selected?.name ?? "MCP Server")}
      detailSubtitle={mcpFormOpen ? "填写连接信息；保存后立即连接并更新可用工具" : "在右侧管理连接、工具暴露与启用状态；点「编辑」修改完整配置"}
      detail={detail}
    />
  );

  /** 新建 / 编辑表单（保留旧表单的字段与 data-control，供载荷回归网钉住）。 */
  function mcpForm(): ReactNode {
    return (
      <form className="mcp-config-form" onSubmit={(event) => void addMcpServer(event)}>
        <div className="mcp-form-grid">
          <label>名称{editingMcp ? <input value={mcpName} disabled title="名称即配置键，不支持改名；需要改名请删除后新建" /> : <input value={mcpName} placeholder="例如 context7" onChange={(event) => setMcpName(event.target.value)} />}</label>
          <label>写入范围<select value={mcpScope} onChange={(event) => setMcpScope(event.target.value as McpServerConfigDraft["scope"])}><option value="project" disabled={activeGroupMatch?.isGroupHome}>{activeGroupMatch?.isGroupHome ? "当前项目（分组会话请选分组或全局）" : "当前项目 .mcp.json"}</option>{activeGroupMatch ? <option value="group">当前分组（{activeGroupMatch.group.name}）.mcp.json</option> : null}<option value="global">用户全局配置</option></select></label>
          <label>连接方式<select value={mcpTransport} onChange={(event) => setMcpTransport(event.target.value as McpServerConfigDraft["transport"])}><option value="stdio">本地命令（stdio）</option><option value="http">远程地址（HTTP）</option></select></label>
          <label>工具暴露<select value={mcpExposure} onChange={(event) => setMcpExposure(event.target.value as NonNullable<McpServerConfigDraft["exposure"]>)}><option value="direct">直连（工具声明给模型）</option><option value="codemode">脚本（codemode，不占前缀）</option></select></label>
          {mcpTransport === "stdio" ? <>
            <label>启动命令<input value={mcpCommand} placeholder="npx" onChange={(event) => setMcpCommand(event.target.value)} /></label>
            <label className="mcp-form-wide">参数（每行一个）<textarea value={mcpArgs} rows={3} placeholder={"-y\ncontext7-mcp"} onChange={(event) => setMcpArgs(event.target.value)} /></label>
            <label className="mcp-form-wide">环境变量（可选，每行 KEY=VALUE）<textarea value={mcpEnv} rows={2} placeholder="API_KEY=xxx" onChange={(event) => setMcpEnv(event.target.value)} /></label>
            <label>超时（秒，可选）<input value={mcpTimeout} inputMode="numeric" placeholder="120" onChange={(event) => setMcpTimeout(event.target.value)} /></label>
          </> : <>
            <label className="mcp-form-wide">服务器地址<input value={mcpUrl} placeholder="https://mcp.example.com/mcp" onChange={(event) => setMcpUrl(event.target.value)} /></label>
            <label>认证<select value={mcpAuth} onChange={(event) => setMcpAuth(event.target.value as NonNullable<McpServerConfigDraft["auth"]>)}><option value="none">无</option><option value="oauth">OAuth</option><option value="bearer-env">Bearer 环境变量</option></select></label>
            {mcpAuth === "bearer-env" && <label>Token 环境变量<input value={mcpBearerTokenEnv} placeholder="MCP_TOKEN" onChange={(event) => setMcpBearerTokenEnv(event.target.value)} /></label>}
            <label className="mcp-form-wide">请求头（可选，每行 名称=值）<textarea value={mcpHeaders} rows={2} placeholder={"X-API-Key=your-key"} onChange={(event) => setMcpHeaders(event.target.value)} /></label>
            <label>超时（秒，可选）<input value={mcpTimeout} inputMode="numeric" placeholder="120" onChange={(event) => setMcpTimeout(event.target.value)} /></label>
            {mcpAuth !== "bearer-env" && <div className="mcp-form-wide mcp-oauth-advanced">
              <button type="button" className="secondary-button compact-button" onClick={() => setMcpOauthOpen((open) => !open)}>{mcpOauthOpen ? "收起 OAuth 高级选项" : "OAuth 高级选项（预注册客户端等，可选）"}</button>
              {mcpOauthOpen && <div className="mcp-oauth-grid">
                <label>客户端 ID<input value={mcpOauth.clientId} placeholder="不填则动态注册" onChange={(event) => setOauthField("clientId", event.target.value)} /></label>
                <label>客户端密钥<input value={mcpOauth.clientSecret} placeholder="可用 ${ENV} 引用环境变量" onChange={(event) => setOauthField("clientSecret", event.target.value)} /></label>
                <label>回调地址<input value={mcpOauth.callbackUrl} placeholder="http://127.0.0.1:1456/callback" onChange={(event) => setOauthField("callbackUrl", event.target.value)} /></label>
                <label>回调端口<input value={mcpOauth.callbackPort} inputMode="numeric" placeholder="不填则随机" onChange={(event) => setOauthField("callbackPort", event.target.value)} /></label>
                <label>授权范围<input value={mcpOauth.scope} placeholder="空格分隔；缺省用服务端声明的范围" onChange={(event) => setOauthField("scope", event.target.value)} /></label>
                <label>客户端注册<select value={mcpOauth.clientRegistration} onChange={(event) => setOauthField("clientRegistration", event.target.value as McpOauthFormState["clientRegistration"])}><option value="">默认（dcr 动态注册）</option><option value="dcr">dcr（动态注册）</option><option value="cimd">cimd（Client ID 文档）</option></select></label>
                <label>客户端名<input value={mcpOauth.clientName} placeholder="pi" onChange={(event) => setOauthField("clientName", event.target.value)} /></label>
                <label>授权服务器元数据<input value={mcpOauth.authServerMetadataUrl} placeholder="https://…（服务端指向错时用）" onChange={(event) => setOauthField("authServerMetadataUrl", event.target.value)} /></label>
              </div>}
            </div>}
          </>}
        </div>
        <p className="resource-form-help">{editingMcp ? `正在编辑 ${editingMcp.name}：名称即配置键不可改；切换「写入范围」会把该条目迁移到另一个配置文件，停用状态保留。保存后立即生效（增减服务器无需重建会话）。` : "添加后会写入 MCP 配置并立即加载。stdio 服务通常由 npx 首次启动；敏感值建议用环境变量名或 ${名称} 引用，不要直接写入配置。"}</p>
        {mcpExposure === "codemode" && <p className="resource-form-help">脚本模式：该服务器的工具不再声明给模型，改为在 codemode 脚本里用 searchTools() / ALL_TOOLS 发现并调用，工具定义不进每次请求的前缀（省 token）。代价是模型必须先写脚本、调用会合并进同一张脚本卡片；适合低频服务器，搜索类这类每轮都要用的建议保持直连。保存后会在后台重新连接并更新工具：工具变化完成即生效，无需发送消息或新建话题。</p>}
        {mcpTransport === "http" && <p className="resource-form-help">认证选 OAuth：保存后回到列表点「认证」，会自动打开系统浏览器完成授权，回调后自动重连；凭据保存在本地（刷新令牌长期有效），只有被授权服务器判定失效时才会提示「重新授权」——那时已保存的凭据仍会保留并优先重试。Bearer 环境变量优先于 OAuth（它的令牌会覆盖请求头里的 Authorization，其余头保留）；该字段填的是**环境变量名**（如 EXA_TOKEN，不是令牌本身），值在系统环境变量里设置，改完需重启应用生效。请求头按字面带上；写了 Authorization 就不再自动走 OAuth；只写 X-API-Key 这类网关头不影响该判定（服务端若答 401 仍会进入「需要认证」并提示走 OAuth，需要彻底避开可用 Bearer 环境变量）。不支持动态客户端注册的服务器用「OAuth 高级选项」填预注册的客户端 ID/密钥与回调地址。注意：环境变量值、请求头值与客户端密钥里的 {"${名称}"} 会被替换成该环境变量的值、「!命令」会执行命令并把输出代入（Pi 展开规则）；敏感值建议用 {"${环境变量}"} 或 Bearer 环境变量而不是明文。</p>}
        <footer className="mcp-form-actions"><button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => { resetMcpForm(); setMcpFormOpen(false); }}><X size={13} />取消</button><button className="primary-button compact-button" type="submit" data-control="mcp-save" disabled={controlsBusy}>{editingMcp ? <Pencil size={13} /> : <Plus size={13} />}{editingMcp ? "保存修改" : "添加 MCP"}</button></footer>
      </form>
    );
  }

  /** 选中条目的完整操作（行内工具暴露 / 启用 / 认证 / 编辑 / 删除）。 */
  function serverDetail(server: McpServerSummary): ReactNode {
    const authorized = server.authState === "authorized";
    // 授权失败但凭据仍保留（可重试）的 server：文案要说清楚「已保留凭据」。
    const retryable = server.authState === "failed";
    const showAuth = !authorized && (server.status === "needs-auth" || server.authState === "pending" || server.authState === "failed" || server.auth === "oauth");
    return (
      <div className="resource-split-detail-stack">
        <div className="resource-item mcp-resource-item" data-mcp-server={server.name}>
          <div className={`resource-item-icon mcp-status-icon ${server.status}`}><Server size={14} /></div>
          <div className="resource-item-copy">
            <strong>{server.name}</strong>
            <small>{resourceScopeLabels[server.scope]} · {server.authState === "pending" ? "等待浏览器授权…" : retryable ? "凭据已保留，待重新授权" : mcpStatusLabels[server.status]} · {server.toolCount} 个工具{server.resourceCount === undefined ? "" : ` · ${server.resourceCount} 个资源`}{server.failedAgoSeconds !== undefined ? ` · ${server.failedAgoSeconds} 秒前失败` : ""}</small>
            {server.error && <em>{server.error}</em>}
          </div>
          <label className="resource-toggle mcp-exposure-toggle" title="工具暴露：直连 = 工具声明给模型（占前缀）；脚本 = codemode，不声明、不占前缀">
            <select
              aria-label={`${server.name} 工具暴露`}
              value={server.exposure ?? "direct"}
              disabled={controlsBusy || server.disabled}
              onChange={(event) => void saveMcpExposure(server, event.target.value as "direct" | "codemode")}
            >
              <option value="direct">直连</option>
              <option value="codemode">脚本</option>
            </select>
          </label>
          <label className="resource-toggle"><input type="checkbox" checked={!server.disabled} disabled={controlsBusy} onChange={(event) => void run({ type: "mcp.server.toggle", name: server.name, enabled: event.target.checked })} /><span>启用</span></label>
          {showAuth && <button className="secondary-button compact-button mcp-auth-button" type="button" disabled={controlsBusy} title={server.authState === "pending" ? "重新打开浏览器里的授权页" : retryable ? `先用已保留的凭据重试 ${server.name}；不行会打开浏览器授权页` : `用浏览器完成 ${server.name} 的 OAuth 授权`} onClick={() => void run({ type: "mcp.server.auth", name: server.name })}><KeyRound size={13} />{server.authState === "pending" ? "重新打开授权页" : retryable ? "重新授权" : "认证"}</button>}
          {authorized && <button className="secondary-button compact-button mcp-auth-button" type="button" disabled={controlsBusy} title={`清除 ${server.name} 已保存的 OAuth 凭据`} onClick={() => void run({ type: "mcp.server.auth.clear", name: server.name })}>清除凭据</button>}
          <button className="icon-button" type="button" title={`编辑 ${server.name}`} aria-label={`编辑 MCP ${server.name}`} disabled={controlsBusy} onClick={() => editMcpServer(server)}><Pencil size={14} /></button>
          <button className="icon-button resource-remove" type="button" title={`删除 ${server.name}`} aria-label={`删除 MCP ${server.name}`} disabled={controlsBusy} onClick={() => void run({ type: "mcp.server.delete", name: server.name, scope: server.scope })}><Trash2 size={14} /></button>
        </div>
        {mcpToolCard(server)}
        <p className="resource-form-help">把 <code>{"<name>/SKILL.md"}</code> 之类资源接进 Pi 的 MCP 扩展：直连会把工具声明进每次请求前缀，脚本模式改由 codemode 发现调用。改用「编辑」可修改启动命令、请求头、认证与超时；停用与删除都是即时命令。</p>
        {resources.diagnostics.length > 0 && <div className="resource-diagnostics"><strong>资源诊断</strong>{resources.diagnostics.map((diagnostic) => <p key={diagnostic}>{diagnostic}</p>)}</div>}
      </div>
    );
  }

  /**
   * 工具清单卡片：名字来自当前会话的工具注册表（`mcp__<server>__<tool>`）。
   * 三种态：有工具 → 列表；已连接但没注册到 → 如实说；未连接/停用 → 说明稍后出现。
   * 标签语义按 exposure 分：codemode = 脚本（不声明给模型）、hidden = 角色级关闭；
   * direct 却不在活动集才是「未激活」（注册与激活之间的瞬时态）。
   */
  function mcpToolCard(server: McpServerSummary): ReactNode {
    const tools = server.tools ?? [];
    const activeCount = tools.filter((tool) => tool.active).length;
    const disabled = server.disabled || server.status === "disabled";
    // 状态板报出的 toolCount 与注册表清单可能短时间不同步（例如运行中的应用还没加载
    // 清单投影这一步）：这时不能声称「没有注册工具」，要如实说清单没同步。
    const reported = server.toolCount;
    const summary = tools.length > 0
      ? `${tools.length} 个${activeCount === tools.length ? "" : ` · ${activeCount} 个已声明`}`
      : disabled
        ? "已停用"
        : reported > 0
          ? "清单未同步"
          : server.status === "connected"
            ? "没有注册工具"
            : "连接后显示";
    return (
      <section className="resource-card mcp-tool-card" data-mcp-tools={server.name}>
        <header className="resource-card-head">
          <span className="resource-card-title"><Wrench size={13} /><strong>工具</strong></span>
          <small>{summary}</small>
        </header>
        {tools.length > 0 ? (
          <>
            <ul className="mcp-tool-list">
              {tools.map((tool) => {
                const tag = tool.exposure === "codemode" ? "脚本" : tool.exposure === "hidden" ? "已关闭" : !tool.active ? "未生效" : undefined;
                const hint = tool.exposure === "codemode"
                  ? "脚本模式：工具已注册但不声明给模型，由 codemode 脚本检索调用"
                  : tool.exposure === "hidden"
                    ? "角色级关闭（hidden）：工具只在注册表里，既不声明给模型，也不能被脚本调用"
                    : !tool.active
                      ? "已注册但还没进入活动集：不声明给模型。通常是刚重连的瞬间，点「重载资源」刷新"
                      : "直连：已声明给模型，每次请求都会带上它的 schema";
                return (
                  <li key={tool.fullName} title={`${tool.fullName}
${hint}`} data-tool-active={tool.active ? "true" : "false"}>
                    <span className={`mcp-tool-dot${tool.active ? " is-active" : ""}`} aria-hidden="true" />
                    <code>{tool.name}</code>
                    {tag && <em title={hint}>{tag}</em>}
                  </li>
                );
              })}
            </ul>
            <p className="mcp-tool-legend">绿点 = 已声明给模型（每次请求都带它的 schema）；「脚本」= 走 codemode 调用、不占前缀；「已关闭」= 被角色级开关关掉；「未生效」= 已注册但还没进活动集，点「重载资源」刷新。</p>
          </>
        ) : (
          <div className="resource-card-body"><p className="mcp-tool-empty">{disabled ? "服务器已停用，不注册工具。" : reported > 0 ? `运行时报告 ${reported} 个工具，但清单还没同步过来：先点右上「重载资源」；仍为空就重启应用（工具名由后台运行时提供）。` : server.status === "connected" ? "服务器已连接，但还没有注册到任何工具——可能需要重新连接或完成授权。" : "连接成功后，这里会列出该服务器注册到会话的工具。"}</p></div>
        )}
      </section>
    );
  }
}

/* ============================================================================
   Skill 页
   ========================================================================== */

interface SkillSettingsProps extends ResourcePageProps {
  /** 从设置页直达对话并预选指定 Skill（如「新建 Skill」「用创建器优化」）；无工作区时不传。 */
  onInvokeSkill?(skillName: string, prompt?: string): void;
  /** 初始打开视图：默认详情；从「用量统计」页点「去 Skill 页管理」时直达统计总览。 */
  initialView?: "detail" | "overview";
  /** 受控视图模式（供「技能中心」方案 B 四分段使用）。 */
  controlledView?: "detail" | "overview";
  /** 隐藏左栏顶部重复的「调用统计与健康度」入口（方案 B 下已提升为顶部分段）。 */
  hideOverviewNav?: boolean;
  /** 受控视图切换回调（例如在全宽健康度视图点击 Skill 跳回「已安装」双栏详情）。 */
  onViewModeChange?(mode: "detail" | "overview"): void;
}

type SkillSortMode = "name" | "hot" | "cold" | "recent";
type SkillUsageFilter = "all" | "active" | "dormant";

const SKILL_CREATOR_SLUG = "chatanytime-skill-creator";
const SKILL_CREATOR_DEFAULT_NAME = "ChatAnyTime 技能创建器";

export function SkillSettings({
  resources,
  onInvokeSkill,
  initialView = "detail",
  controlledView,
  hideOverviewNav = false,
  onViewModeChange
}: SkillSettingsProps): ReactNode {
  const { run, controlsBusy, localError } = useResourceRunner("资源操作失败");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [innerViewMode, setInnerViewMode] = useState<"detail" | "overview">(initialView);
  const viewMode = controlledView ?? innerViewMode;
  const setViewMode = (next: "detail" | "overview"): void => {
    if (controlledView === undefined) setInnerViewMode(next);
    onViewModeChange?.(next);
  };
  const [view, setView] = useState<"preview" | "source">("preview");
  const [previewFilePath, setPreviewFilePath] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [sortMode, setSortMode] = useState<SkillSortMode>("name");
  const [usageFilter, setUsageFilter] = useState<SkillUsageFilter>("all");
  const [usageDays, setUsageDays] = useState<number>(30);
  const [usageAgentId, setUsageAgentId] = useState<string>("");

  const skills = resources.allSkills ?? resources.skills;
  const activeWorkspace = useDesktopStore((state) => state.snapshot.workspace);
  const agents = useDesktopStore((state) => state.settings.agents);
  const skillUsage = useDesktopStore((state) => state.skillUsage);
  const skillUsageLoading = useDesktopStore((state) => state.skillUsageLoading);
  const requestSkillUsage = useDesktopStore((state) => state.requestSkillUsage);
  const backfillSkillUsage = useDesktopStore((state) => state.backfillSkillUsage);
  const clearSkillUsage = useDesktopStore((state) => state.clearSkillUsage);
  const intranetConfig = useDesktopStore((state) => state.intranetSource.config);
  const intranetStore = useDesktopStore((state) => state.intranetStore);
  const publicStore = useDesktopStore((state) => state.skillStore);

  useEffect(() => {
    if (controlledView === undefined) setInnerViewMode(initialView);
  }, [initialView, controlledView]);

  useEffect(() => {
    requestSkillUsage(usageDays, usageAgentId || undefined);
  }, [usageDays, usageAgentId, requestSkillUsage]);

  // 进入 Skill 页时若已配置内网商店且 5 分钟内未检查过，自动发起一次轻量批量更新检查（只提醒不静默覆盖）。
  useEffect(() => {
    if (!intranetConfig || intranetStore.updatesChecking) return;
    if (intranetStore.updatesCheckedAt && Date.now() - intranetStore.updatesCheckedAt < 5 * 60_000) return;
    useDesktopStore.setState((state) => ({ intranetStore: { ...state.intranetStore, updatesChecking: true, updatesError: undefined } }));
    void window.piDesktop.send({ type: "skill-store.check-updates", requestId: newStoreRequestId(), source: "intranet" });
  }, [intranetConfig, intranetStore.updatesCheckedAt, intranetStore.updatesChecking]);

  const storeInstallByKey = useMemo(() => {
    const map = new Map<string, SkillStoreInstallSummary>();
    for (const record of [...publicStore.installs, ...intranetStore.installs]) {
      map.set(`${record.scope}:${record.slug.toLowerCase()}`, record);
    }
    return map;
  }, [intranetStore.installs, publicStore.installs]);

  function storeMetaForSkill(skill: SkillSummary): { install?: SkillStoreInstallSummary; update?: SkillStoreUpdateItem; hasUpdate: boolean } {
    if (!skill.slug || (skill.scope !== "global" && skill.scope !== "project")) return { hasUpdate: false };
    const install = storeInstallByKey.get(`${skill.scope}:${skill.slug.toLowerCase()}`);
    if (!install) return { hasUpdate: false };
    const updatesMap = (install.sourceId === "intranet" ? intranetStore.updates : publicStore.updates) ?? {};
    const update = updatesMap[install.slug];
    const hasUpdate = Boolean(update?.exists && update.version && update.version !== install.version);
    return { install, update, hasUpdate };
  }

  function triggerStoreUpdateCheck(): void {
    if (intranetConfig) {
      useDesktopStore.setState((state) => ({ intranetStore: { ...state.intranetStore, updatesChecking: true, updatesError: undefined } }));
      void window.piDesktop.send({ type: "skill-store.check-updates", requestId: newStoreRequestId(), source: "intranet" });
    }
    if (publicStore.installs.some((record) => record.sourceId === "public")) {
      useDesktopStore.setState((state) => ({ skillStore: { ...state.skillStore, updatesChecking: true, updatesError: undefined } }));
      void window.piDesktop.send({ type: "skill-store.check-updates", requestId: newStoreRequestId(), source: "public" });
    }
  }

  function upgradeInstalledSkill(install: SkillStoreInstallSummary, latestVersion: string): void {
    const source: SkillStoreSource = install.sourceId;
    const requestId = newStoreRequestId();
    if (install.locallyModified) {
      if (!window.confirm(`检测到 ${install.slug} 存在本地修改。升级到 v${latestVersion} 时将自动把当前目录备份为 ${install.slug}.bak-<时间戳>，确认继续？`)) return;
    }
    if (source === "intranet") {
      useDesktopStore.setState((state) => ({ intranetStore: { ...state.intranetStore, installing: { requestId, slug: install.slug }, lastInstall: undefined } }));
    } else {
      useDesktopStore.setState((state) => ({ skillStore: { ...state.skillStore, installing: { requestId, slug: install.slug }, lastInstall: undefined } }));
    }
    void window.piDesktop.send({
      type: "skill-store.install",
      requestId,
      source,
      slug: install.slug,
      scope: install.scope,
      version: latestVersion,
      confirmReplace: true
    });
  }

  const usageByKey = useMemo(() => {
    const map = new Map<string, SkillUsageEntry>();
    for (const entry of skillUsage?.items ?? []) {
      if (entry.skillId) map.set(entry.skillId, entry);
      map.set(`slug:${entry.slug.toLowerCase()}`, entry);
    }
    return map;
  }, [skillUsage]);

  function usageForSkill(skill: SkillSummary): SkillUsageEntry | undefined {
    return usageByKey.get(skill.id) ?? (skill.slug ? usageByKey.get(`slug:${skill.slug.toLowerCase()}`) : undefined);
  }

  const visibleSkills = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = skills.filter((skill) => {
      if (keyword && !`${skill.name} ${skill.slug ?? ""} ${skill.description} ${skill.workspacePath ?? ""}`.toLowerCase().includes(keyword)) return false;
      if (usageFilter === "all" || !skillUsage) return true;
      const stat = usageForSkill(skill);
      const count = stat?.total ?? 0;
      if (usageFilter === "active") return count > 0;
      return skill.enabled && count === 0;
    });
    if (sortMode === "name" || !skillUsage) return filtered;
    return [...filtered].sort((left, right) => {
      const l = usageForSkill(left);
      const r = usageForSkill(right);
      const lTotal = l?.total ?? 0;
      const rTotal = r?.total ?? 0;
      if (sortMode === "hot") return (rTotal - lTotal) || ((r?.allTimeTotal ?? 0) - (l?.allTimeTotal ?? 0)) || left.name.localeCompare(right.name);
      if (sortMode === "cold") return (lTotal - rTotal) || ((l?.allTimeTotal ?? 0) - (r?.allTimeTotal ?? 0)) || left.name.localeCompare(right.name);
      return ((r?.lastAt ?? 0) - (l?.lastAt ?? 0)) || (rTotal - lTotal) || left.name.localeCompare(right.name);
    });
  }, [skills, query, usageFilter, sortMode, skillUsage, usageByKey]);

  const selected: SkillSummary | undefined = skills.find((skill) => skill.id === selectedId) ?? skills[0];
  const selectedUsage = selected ? usageForSkill(selected) : undefined;
  const selectedStore = selected ? storeMetaForSkill(selected) : { hasUpdate: false };
  const storeInstallingSlug = intranetStore.installing?.slug ?? publicStore.installing?.slug;
  // 正文与附件清单按需读取（目录推送不带正文）：缓存放在 store，按 id 归位。
  const detail = useDesktopStore((state) => (selected ? state.skillDetails[selected.id] : undefined));
  const filePreviewKey = selected && previewFilePath ? `${selected.id}:${previewFilePath}` : undefined;
  const filePreview = useDesktopStore((state) => (filePreviewKey ? state.skillFilePreviews[filePreviewKey] : undefined));
  const creatorSkill = skills.find((skill) => skill.slug === SKILL_CREATOR_SLUG) ?? skills.find((skill) => skill.name === SKILL_CREATOR_DEFAULT_NAME);

  useEffect(() => {
    if (viewMode !== "detail" || !selected || detail) return;
    void window.piDesktop.send({ type: "skill.inspect", id: selected.id });
  }, [viewMode, selected?.id, detail]);

  useEffect(() => {
    setPreviewFilePath(undefined);
    setConfirmDeleteId(undefined);
  }, [selected?.id]);

  function selectSkillDetail(id: string): void {
    setSelectedId(id);
    setViewMode("detail");
  }

  const railItems = visibleSkills.map((skill) => {
    const stat = skillUsage ? usageForSkill(skill) : undefined;
    const count = stat?.total ?? 0;
    const storeMeta = storeMetaForSkill(skill);
    return (
      <SplitRailItem
        key={skill.id}
        icon={<Puzzle size={13} />}
        title={skill.name}
        subtitle={skill.description || "未填写说明"}
        active={viewMode === "detail" && selected?.id === skill.id}
        muted={!skill.enabled}
        // 保持 .resource-split-rail-badge 纯粹展示作用域/停用；频次与更新独立放旁侧小标签，直观又不破坏样式与契约。
        badge={(
          <span className="skill-rail-badges">
            {storeMeta.hasUpdate && <span className="skill-rail-update-dot" title={`商店有新版 v${storeMeta.update?.version}`}>有更新</span>}
            {skillUsage && <span className={count === 0 ? "skill-rail-count is-zero" : "skill-rail-count"}>{count}次</span>}
            <em
              className={skill.enabled ? "resource-split-rail-badge scope" : "resource-split-rail-badge off"}
              title={skill.workspacePath}
            >
              {skill.enabled ? skillScopeLabel(skill, activeWorkspace) : "停用"}
            </em>
          </span>
        )}
        onClick={() => selectSkillDetail(skill.id)}
      />
    );
  });

  const files = detail?.files ?? [];
  const filesBytes = files.reduce((sum, file) => sum + file.size, 0);
  // 附件卡右上角的一行小结：读取失败时不能报「无附带文件」（那是说谎）。
  const filesSummary = !detail
    ? "读取中…"
    : detail.error
      ? "读取失败"
      : files.length === 0
        ? "无附带文件"
        : `${files.length}${detail.filesTruncated ? "+" : ""} 个文件 · ${formatBytes(filesBytes)}`;

  /** 重读 SKILL.md（文件可能在外部被编辑过；目录本身没变化，不必重载资源）。 */
  function reloadDetail(): void {
    if (selected) void window.piDesktop.send({ type: "skill.inspect", id: selected.id });
  }

  function toggleAttachmentPreview(path: string): void {
    if (!selected) return;
    if (previewFilePath === path) {
      setPreviewFilePath(undefined);
      return;
    }
    setPreviewFilePath(path);
    const cacheKey = `${selected.id}:${path}`;
    if (!useDesktopStore.getState().skillFilePreviews[cacheKey]) {
      void window.piDesktop.send({ type: "skill.inspect-file", id: selected.id, path });
    }
  }

  const canFork = Boolean(selected && selected.filePath && (selected.scope === "bundled" || selected.source === "共享目录"));
  const canDelete = Boolean(selected && selected.filePath && (selected.scope === "project" || (selected.scope === "global" && selected.source === "用户资源")));

  async function handleToggleSkill(id: string, enabled: boolean): Promise<void> {
    const ok = await run({ type: "skill.toggle", id, enabled });
    if (ok) requestSkillUsage(usageDays, usageAgentId || undefined);
  }

  async function handleFork(): Promise<void> {
    if (!selected) return;
    const ok = await run({ type: "skill.fork", id: selected.id });
    if (ok) {
      clearSkillDetails();
      requestSkillUsage(usageDays, usageAgentId || undefined);
    }
  }

  async function handleDeleteById(id: string): Promise<void> {
    const ok = await run({ type: "skill.delete", id });
    if (ok) {
      setConfirmDeleteId(undefined);
      if (selectedId === id) setSelectedId(undefined);
      clearSkillDetails();
      requestSkillUsage(usageDays, usageAgentId || undefined);
    }
  }

  function invokeCreatorForNew(): void {
    if (!onInvokeSkill) return;
    onInvokeSkill(creatorSkill?.name ?? SKILL_CREATOR_DEFAULT_NAME, "我想创建一个新的 Skill：");
  }

  function invokeCreatorForSkill(target: SkillSummary): void {
    if (!onInvokeSkill) return;
    const location = target.filePath ? `（路径：${target.filePath}）` : "";
    onInvokeSkill(creatorSkill?.name ?? SKILL_CREATOR_DEFAULT_NAME, `请帮我审查并优化现有 Skill「${target.name}」${location}：`);
  }

  const railTopNode = (
    <div className="skill-rail-top">
      {!hideOverviewNav && (
        <button
          type="button"
          className={viewMode === "overview" ? "skill-usage-nav-item active" : "skill-usage-nav-item"}
          onClick={() => setViewMode("overview")}
        >
          <span className="skill-usage-nav-icon"><BarChart3 size={13} /></span>
          <span className="skill-usage-nav-copy">
            <strong>调用统计与健康度</strong>
            <small>
              {skillUsage
                ? `近 ${usageDays || "全"} ${usageDays ? "天" : ""} ${skillUsage.totalCalls} 次 · ${skillUsage.dormantSkillCount} 沉睡`
                : "冷热排行与沉睡清理"}
            </small>
          </span>
        </button>
      )}
      <div className="skill-rail-filters">
        <select aria-label="Skill 排序方式" value={sortMode} onChange={(event) => setSortMode(event.target.value as SkillSortMode)}>
          <option value="name">按名称</option>
          <option value="hot">高频优先</option>
          <option value="cold">冷门优先</option>
          <option value="recent">最近使用</option>
        </select>
        <select aria-label="Skill 活跃筛选" value={usageFilter} onChange={(event) => setUsageFilter(event.target.value as SkillUsageFilter)}>
          <option value="all">全部</option>
          <option value="active">常用(&gt;0)</option>
          <option value="dormant">沉睡(0次)</option>
        </select>
      </div>
    </div>
  );

  const detailNode = viewMode === "overview"
    ? (
      <SkillUsageBoard
        stats={skillUsage}
        loading={skillUsageLoading}
        days={usageDays}
        agentId={usageAgentId}
        agents={agents}
        controlsBusy={controlsBusy}
        skills={skills}
        activeWorkspace={activeWorkspace}
        onChangeDays={setUsageDays}
        onChangeAgent={setUsageAgentId}
        onRefresh={() => requestSkillUsage(usageDays, usageAgentId || undefined)}
        onBackfill={() => backfillSkillUsage(usageDays, usageAgentId || undefined)}
        onClear={() => clearSkillUsage(usageDays, usageAgentId || undefined)}
        onSelectSkill={selectSkillDetail}
        onDisableSkill={(id) => void handleToggleSkill(id, false)}
        onDeleteSkill={(id) => void handleDeleteById(id)}
        onOptimizeSkill={onInvokeSkill && creatorSkill?.enabled !== false ? invokeCreatorForSkill : undefined}
      />
    )
    : selected
    ? (
      <div className="skill-detail" data-skill-id={selected.id}>
        <section className="skill-overview">
          <p className="skill-overview-text">{selected.description || "未填写说明"}</p>
          <div className="skill-meta">
            <span><em>来源</em>{selected.source}</span>
            <span title={selected.workspacePath}><em>作用域</em>{skillScopeLabel(selected, activeWorkspace)}</span>
            {selectedStore.install && (
              <span><em>商店版本</em>v{selectedStore.install.version}（{selectedStore.install.sourceId === "intranet" ? "内网商店" : "公开 SkillHub"}{selectedStore.install.locallyModified ? " · 本地已改" : ""}）</span>
            )}
            {selected.slug && selected.slug !== selected.name && <span><em>目录</em><code>{selected.slug}</code></span>}
            <span><em>调用</em><code>{`/skill:${selected.name}`}</code></span>
            {selected.disableModelInvocation && <span><em>模型调用</em>仅手动</span>}
          </div>
          {selectedStore.install && selectedStore.hasUpdate && selectedStore.update?.version && (
            <div className="skill-store-update-strip">
              <div>
                <strong>发现新版本：v{selectedStore.install.version} → v{selectedStore.update.version}</strong>
                {selectedStore.update.changelog && <small>变更说明：{selectedStore.update.changelog}</small>}
                {selectedStore.install.locallyModified && <small>检测到本地修改，升级时将自动保留旧目录备份。</small>}
              </div>
              <button
                className="primary-button compact-button"
                type="button"
                disabled={controlsBusy || Boolean(storeInstallingSlug)}
                onClick={() => upgradeInstalledSkill(selectedStore.install!, selectedStore.update!.version!)}
              ><Download size={13} />{storeInstallingSlug === selectedStore.install.slug ? "升级中…" : `升级到 v${selectedStore.update.version}`}</button>
            </div>
          )}
          {selectedStore.install && selectedStore.update && !selectedStore.update.exists && (
            <p className="skill-note">该技能在来源商店中已不存在或已下架，本地副本仍可正常使用。</p>
          )}
          {selectedUsage && (
            <div className="skill-usage-strip">
              <span><strong>{usageDays > 0 ? `近 ${usageDays} 天` : "累计"} {selectedUsage.total} 次</strong>{usageDays > 0 && selectedUsage.allTimeTotal > selectedUsage.total ? `（总计 ${selectedUsage.allTimeTotal} 次）` : ""}</span>
              <span>手动 {selectedUsage.manual} / 自动 {selectedUsage.auto} / 自动化 {selectedUsage.automation}</span>
              <span>最近使用：{selectedUsage.lastAt ? formatLastUsed(selectedUsage.lastAt) : "从未"}</span>
              {selectedUsage.prefixChars > 0 && <span>前缀约 {selectedUsage.prefixChars} 字</span>}
            </div>
          )}
          {selectedUsage && selected.enabled && !selected.disableModelInvocation && selectedUsage.total === 0 && (
            <p className="skill-note">该 Skill 在{usageDays > 0 ? `近 ${usageDays} 天` : "历史记录"}内未被调用（常驻前缀约 {selectedUsage.prefixChars} 字）；若暂不需要可先停用，或优化触发描述。</p>
          )}
          {selected.overrides && selected.overrides.length > 0 && (
            <p className="skill-override-note">已覆盖低优先级同名 Skill：{selected.overrides.join("、")}</p>
          )}
          {selected.warnings && selected.warnings.length > 0 && (
            <div className="skill-warnings" role="note">
              <AlertTriangle size={13} />
              <div>{selected.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>
            </div>
          )}
          {selected.filePath && <code className="skill-path" title={selected.filePath}>{selected.filePath}</code>}
          <div className="skill-actions">
            {selected.filePath && (
              <button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => void run({ type: "skill.reveal", id: selected.id })}><FolderOpen size={13} />打开目录</button>
            )}
            {canFork && (
              <button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => void handleFork()}><Copy size={13} />复制到全局自定义</button>
            )}
            {onInvokeSkill && creatorSkill?.enabled !== false && (
              <button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => invokeCreatorForSkill(selected)}><Sparkles size={13} />用创建器优化</button>
            )}
            {canDelete && (
              confirmDeleteId === selected.id
                ? (
                  <span className="skill-delete-confirm">
                    <button className="danger-button compact-button" type="button" disabled={controlsBusy} onClick={() => void handleDeleteById(selected.id)}><Trash2 size={13} />确认删除</button>
                    <button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => setConfirmDeleteId(undefined)}>取消</button>
                  </span>
                )
                : <button className="secondary-button compact-button skill-delete-trigger" type="button" disabled={controlsBusy} onClick={() => setConfirmDeleteId(selected.id)}><Trash2 size={13} />删除</button>
            )}
          </div>
        </section>

        <section className="resource-card skill-card skill-content-card">
          <header className="resource-card-head">
            <span className="resource-card-title"><FileText size={13} /><strong>SKILL.md</strong></span>
            <small>{detail ? (detail.error ? "读取失败" : `${formatBytes(contentBytes(detail.content))} · ${detail.content.split(/\r?\n/u).length} 行`) : "读取中…"}</small>
            <div className="resource-card-actions">
              <div className="skill-view-switch" role="group" aria-label="SKILL.md 显示方式">
                <button type="button" className={view === "preview" ? "active" : ""} aria-pressed={view === "preview"} onClick={() => setView("preview")}>预览</button>
                <button type="button" className={view === "source" ? "active" : ""} aria-pressed={view === "source"} onClick={() => setView("source")}>源码</button>
              </div>
              <button className="icon-button" type="button" title="重新读取 SKILL.md" aria-label="重新读取 SKILL.md" onClick={reloadDetail}><RefreshCw size={13} /></button>
            </div>
          </header>
          <div className="skill-content-body">
            {!detail
              ? <p className="skill-note">正在读取 SKILL.md…</p>
              : detail.error
                ? <p className="skill-error">{detail.error}</p>
                : view === "source"
                  ? <pre className="resource-split-template skill-source"><code>{detail.content}</code></pre>
                  : <MarkdownPreviewContent content={stripFrontmatter(detail.content)} windowed={false} artifactPrefix={`skill-${selected.id}`} onOpenArtifact={ignoreArtifact} />}
            {detail?.contentTruncated && <p className="skill-note">SKILL.md 较大，此处只显示前面一部分；完整内容请直接打开上面的路径。</p>}
          </div>
        </section>

        <section className="resource-card skill-card skill-files-card">
          <header className="resource-card-head">
            <span className="resource-card-title"><Paperclip size={13} /><strong>附件</strong></span>
            <small>{filesSummary}</small>
          </header>
          {files.length > 0 && (
            <ul className="skill-file-list">
              {files.map((file) => {
                const active = previewFilePath === file.path;
                return (
                  <li key={file.path} className={active ? "active" : undefined}>
                    <button type="button" className="skill-file-row" aria-expanded={active} onClick={() => toggleAttachmentPreview(file.path)}>
                      <span className="skill-file-icon">{skillFileIcon(file.path)}</span>
                      <code>{file.path}</code>
                      <em>{formatBytes(file.size)}</em>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {previewFilePath && (
            <div className="skill-file-preview">
              <div className="skill-file-preview-head">
                <code>{previewFilePath}</code>
                <button type="button" className="icon-button" title="关闭附件预览" aria-label="关闭附件预览" onClick={() => setPreviewFilePath(undefined)}><X size={12} /></button>
              </div>
              <div className="skill-file-preview-body">
                {!filePreview
                  ? <p className="skill-note">正在读取附件…</p>
                  : filePreview.error
                    ? <p className="skill-error">{filePreview.error}</p>
                    : filePreview.binary
                      ? <p className="skill-note">这是二进制文件，无法文本预览；请点击上方「打开目录」查看。</p>
                      : previewFilePath.toLowerCase().endsWith(".md")
                        ? <MarkdownPreviewContent content={filePreview.content} windowed={false} artifactPrefix={`skill-file-${selected.id}`} onOpenArtifact={ignoreArtifact} />
                        : <pre className="resource-split-template skill-source"><code>{filePreview.content}</code></pre>}
                {filePreview?.truncated && <p className="skill-note">附件较大，仅展示前一部分内容；完整文件请点击「打开目录」查看。</p>}
              </div>
            </div>
          )}
          {detail && files.length === 0 && !detail.error && <div className="skill-content-body"><p className="skill-note">这个 Skill 只包含 SKILL.md，没有附带文件。</p></div>}
          {detail?.filesTruncated && <div className="skill-content-body"><p className="skill-note">附件较多，此处只列出一部分；完整清单请直接打开上面的路径。</p></div>}
        </section>

        <details className="skill-rules">
          <summary>Skill 从哪里来、怎么生效</summary>
          <p>把 <code>{`<slug>/SKILL.md`}</code> 放到全局目录 <code>pidesktop-skills/</code>、共享目录 <code>~/.agents/skills/</code> 或项目目录 <code>.pidesktop-skills/</code> 即可被发现，启用后会注入系统提示供模型调用（声明 <code>disable-model-invocation: true</code> 则仅支持手动 <code>/skill:</code> 调用）。标「内置」的是随应用分发的内置 Skill（安装目录 <code>resources/skills/</code>）；点击「复制到全局自定义」即可生成个人覆写副本（同名优先级：当前项目 &gt; 全局 &gt; 内置 &gt; 共享）。</p>
        </details>
        {resources.diagnostics.length > 0 && <div className="resource-diagnostics"><strong>资源诊断</strong>{resources.diagnostics.map((diagnostic) => <p key={diagnostic}>{diagnostic}</p>)}</div>}
      </div>
    )
    : <p className="resource-empty">当前没有发现 Skill。把 <code>&lt;slug&gt;/SKILL.md</code> 放进资源目录后点「重载资源」。</p>;

  if (hideOverviewNav && viewMode === "overview") {
    return (
      <div className="resource-page resource-split-page skill-health-full-page" data-pane="resource-settings">
        <header className="resource-page-head">
          <span className="resource-page-title">
            <strong>Skill 调用统计与健康度</strong>
            <small>区分手动 / 自动 / 自动化调用，识别高频技能与占用前缀的沉睡技能</small>
          </span>
          <span className="resource-page-actions">
            <button
              className="secondary-button compact-button"
              type="button"
              data-control="resource-reload"
              disabled={controlsBusy}
              onClick={() => {
                clearSkillDetails();
                void run({ type: "resources.reload" });
                requestSkillUsage(usageDays, usageAgentId || undefined);
                triggerStoreUpdateCheck();
              }}
            >
              <RefreshCw size={13} className={controlsBusy ? "spinning" : undefined} />重载资源
            </button>
          </span>
        </header>
        {localError && <div className="resource-error">{localError}</div>}
        <div className="skill-health-full-body">
          {detailNode}
        </div>
      </div>
    );
  }

  return (
    <SplitPage
      title="Skill"
      description="发现即列在这里；启用后注入系统提示供模型调用"
      count={skills.length}
      controlsBusy={controlsBusy}
      localError={localError}
      // SKILL.md 可能刚在外部改过：重载资源前先清详情缓存，选中效应会重新读取；同时刷新商店更新检查。
      onReload={() => { clearSkillDetails(); void run({ type: "resources.reload" }); requestSkillUsage(usageDays, usageAgentId || undefined); triggerStoreUpdateCheck(); }}
      query={query}
      onQuery={setQuery}
      searchPlaceholder="搜索 Skill 名称、目录或说明"
      railEmpty="当前没有发现 Skill"
      railTop={railTopNode}
      railItems={railItems}
      newLabel={onInvokeSkill ? "新建 Skill" : undefined}
      onNew={onInvokeSkill ? invokeCreatorForNew : undefined}
      detailTitle={viewMode === "overview" ? "Skill 调用统计与健康度" : (selected?.name ?? "Skill")}
      detailSubtitle={viewMode === "overview" ? "区分手动 / 自动 / 自动化调用，识别高频技能与占用前缀的沉睡技能" : (selected ? "SKILL.md 正文与附件清单按需读取；点击附件可预览，启用开关即时生效" : "选中左侧条目查看内容与附件")}
      detailActions={viewMode === "detail" && selected && (
        <label className="resource-switch" title={selected.toggleable ? "启用后注入系统提示，模型可按需调用" : "该 Skill 由运行时动态提供，不可关闭"}>
          <input type="checkbox" checked={selected.enabled} disabled={controlsBusy || !selected.toggleable} onChange={(event) => void handleToggleSkill(selected.id, event.target.checked)} />
          <span>{selected.enabled ? "已启用" : "已停用"}</span>
        </label>
      )}
      detail={detailNode}
    />
  );
}

/** 设置页没有预览面板：SKILL.md 里的 HTML 围栏会渲染成 artifact 卡，点击不做事（也不该做事）。 */
function ignoreArtifact(): void {}

/** SKILL.md 的 frontmatter 在渲染预览里是噪音（name/description 已在概览展示）；源码视图保留原文。 */
function stripFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "");
}

/** 附件行图标：只按扩展名粗分三类，足够扫读（不解析文件内容）。 */
function skillFileIcon(path: string): ReactNode {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"].includes(extension)) return <ImageIcon size={13} />;
  if (["ts", "tsx", "js", "jsx", "mjs", "py", "sh", "ps1", "css", "html", "sql", "json"].includes(extension)) return <FileCode2 size={13} />;
  if (["md", "markdown", "txt", "yaml", "yml", "toml", "ini", "csv"].includes(extension)) return <FileText size={13} />;
  return <File size={13} />;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 正文字节数（UTF-8）：中文 SKILL.md 的「字符数」与文件大小差三倍，展示必须按字节。 */
function contentBytes(content: string): number {
  return new TextEncoder().encode(content).length;
}

/* ============================================================================
   自定义命令页
   ========================================================================== */

export function CommandSettings({ resources }: ResourcePageProps): ReactNode {
  const { run, controlsBusy, localError } = useResourceRunner("资源操作失败");
  const [query, setQuery] = useState("");
  const [selectedName, setSelectedName] = useState<string>();
  const [commandFormOpen, setCommandFormOpen] = useState(false);
  const [editingCommand, setEditingCommand] = useState<string>();
  const [commandName, setCommandName] = useState("");
  const [commandDescription, setCommandDescription] = useState("");
  const [commandTemplate, setCommandTemplate] = useState("");
  const [commandScope, setCommandScope] = useState<CommandDraft["scope"]>("project");
  const activeWorkspace = useDesktopStore((state) => state.snapshot.workspace);
  const workspaceGroups = useDesktopStore((state) => state.snapshot.workspaceGroups);
  const activeGroupMatch = useMemo(() => findGroupForWorkspace(workspaceGroups, activeWorkspace), [workspaceGroups, activeWorkspace]);
  const workspaceOpen = Boolean(activeWorkspace) && !activeGroupMatch?.isGroupHome;

  const commands = resources.commands;
  const visibleCommands = commands.filter((entry) => `${entry.name} ${entry.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selected: CommandSummary | undefined = commands.find((entry) => entry.name === selectedName) ?? commands[0];

  /** 编辑已有命令：回填表单并展开（名字锁定，改名=删旧建新）。 */
  function editCommand(entry: CommandSummary): void {
    setSelectedName(entry.name);
    setEditingCommand(entry.name);
    setCommandName(entry.name);
    setCommandDescription(entry.description);
    setCommandTemplate(entry.template ?? "");
    setCommandScope(entry.scope === "project" ? "project" : entry.scope === "group" ? "group" : "global");
    setCommandFormOpen(true);
  }

  function openCreate(): void {
    setEditingCommand(undefined);
    setCommandName("");
    setCommandDescription("");
    setCommandTemplate("");
    setCommandScope(activeGroupMatch?.isGroupHome ? "group" : workspaceOpen ? "project" : "global");
    setCommandFormOpen(true);
  }

  function selectCommand(name: string): void {
    setSelectedName(name);
    setCommandFormOpen(false);
  }

  async function saveCommand(event: FormEvent): Promise<void> {
    event.preventDefault();
    const success = await run({ type: "command.save", command: { name: commandName.trim(), description: commandDescription.trim() || undefined, template: commandTemplate, scope: commandScope } });
    if (!success) return;
    setSelectedName(commandName.trim());
    setCommandFormOpen(false);
    setEditingCommand(undefined);
    setCommandName("");
    setCommandDescription("");
    setCommandTemplate("");
  }

  const railItems = visibleCommands.map((entry) => (
    <SplitRailItem
      key={entry.name}
      icon={<Zap size={13} />}
      title={`/${entry.name}`}
      subtitle={entry.description || "自定义命令"}
      active={!commandFormOpen && selected?.name === entry.name}
      badge={<em className="resource-split-rail-badge">{resourceScopeLabels[entry.scope]}</em>}
      onClick={() => selectCommand(entry.name)}
    />
  ));

  const detail = commandFormOpen
    ? (
      <form className="mcp-config-form" onSubmit={(event) => void saveCommand(event)}>
        <div className="mcp-form-grid">
          <label>命令名{editingCommand ? <input value={commandName} disabled title="编辑时不改名；需要改名请删除后新建" /> : <input value={commandName} placeholder="例如 commit（支持中文）" onChange={(event) => setCommandName(event.target.value)} />}</label>
          <label>写入范围<select value={commandScope} onChange={(event) => setCommandScope(event.target.value as CommandDraft["scope"])}><option value="project" disabled={!workspaceOpen}>{workspaceOpen ? "当前项目 .pidesktop-commands/" : "当前项目（需单工作区会话）"}</option>{activeGroupMatch ? <option value="group">当前分组（{activeGroupMatch.group.name}）</option> : null}<option value="global">用户全局 pidesktop-commands/</option></select></label>
          <label className="mcp-form-wide">说明（菜单副标题，可空）<input value={commandDescription} placeholder="例如 为当前改动生成提交信息" onChange={(event) => setCommandDescription(event.target.value)} /></label>
          <label className="mcp-form-wide">提示词模板（$ARGUMENTS 替换为发送时输入的参数）<textarea value={commandTemplate} rows={6} placeholder={"读取暂存区改动，按 type(scope): 中文描述 规范生成提交：$ARGUMENTS"} onChange={(event) => setCommandTemplate(event.target.value)} /></label>
        </div>
        <footer className="mcp-form-actions"><button className="secondary-button compact-button" type="button" disabled={controlsBusy} onClick={() => setCommandFormOpen(false)}><X size={13} />取消</button><button className="primary-button compact-button" type="submit" data-control="command-save" disabled={controlsBusy}>{editingCommand ? <Pencil size={13} /> : <Plus size={13} />}{editingCommand ? "保存修改" : "添加命令"}</button></footer>
      </form>
    )
    : selected
      ? (
        <div className="resource-split-detail-stack">
          <div className="resource-item" data-command-name={selected.name}>
            <div className="resource-item-icon"><Zap size={14} /></div>
            <div className="resource-item-copy"><strong>/{selected.name}</strong><small>{selected.description || "自定义命令"}</small><em>{resourceScopeLabels[selected.scope]}{selected.filePath ? ` · ${selected.filePath}` : ""}</em></div>
            <button className="icon-button" type="button" title={`编辑 ${selected.name}`} aria-label={`编辑命令 ${selected.name}`} disabled={controlsBusy} onClick={() => editCommand(selected)}><Pencil size={14} /></button>
            <button className="icon-button resource-remove" type="button" title={`删除 ${selected.name}`} aria-label={`删除命令 ${selected.name}`} disabled={controlsBusy} onClick={() => void run({ type: "command.delete", name: selected.name, scope: selected.scope === "project" ? "project" : selected.scope === "group" ? "group" : "global" })}><Trash2 size={14} /></button>
          </div>
          <p className="resource-form-help">md 模板文件名即命令名，正文支持 <code>$ARGUMENTS</code> 占位符；放到全局目录 <code>pidesktop-commands/</code> 或项目目录 <code>.pidesktop-commands/</code>（项目同名覆盖全局），也可直接在这里创建维护。输入框 <code>/命令名</code> 调用，改完下次发送即生效。</p>
          {selected.template && <pre className="resource-split-template"><code>{selected.template}</code></pre>}
          {resources.diagnostics.length > 0 && <div className="resource-diagnostics"><strong>资源诊断</strong>{resources.diagnostics.map((diagnostic) => <p key={diagnostic}>{diagnostic}</p>)}</div>}
        </div>
      )
      : <p className="resource-empty">还没有自定义命令。点左下「添加命令」创建，或把 md 模板放进命令目录后重载资源。</p>;

  return (
    <SplitPage
      title="自定义命令"
      description="输入框 /命令名 调用；改完下次发送即生效"
      count={commands.length}
      controlsBusy={controlsBusy}
      localError={localError}
      onReload={() => void run({ type: "resources.reload" })}
      query={query}
      onQuery={setQuery}
      searchPlaceholder="搜索命令名或说明"
      railEmpty="当前没有自定义命令"
      railItems={railItems}
      newLabel="添加命令"
      newControl="command-add"
      onNew={() => commandFormOpen ? setCommandFormOpen(false) : openCreate()}
      detailTitle={commandFormOpen ? (editingCommand ? `编辑 /${editingCommand}` : "添加自定义命令") : (selected ? `/${selected.name}` : "自定义命令")}
      detailSubtitle={commandFormOpen ? "模板里的 $ARGUMENTS 会替换成发送时输入的参数" : "选中左侧命令查看模板；点「编辑」修改或「添加命令」新建"}
      detail={detail}
    />
  );
}

/** 兼容别名：既有调用点与 MCP 表单回归测试仍引用 ResourceSettings。 */
export { McpSettings as ResourceSettings };

/** `KEY=VALUE` 逐行解析的键名规则（环境变量名 / 请求头名）。 */
const ENV_VAR_LINES = { label: "环境变量", keyPattern: /^[A-Za-z_][A-Za-z0-9_]*$/u };
/** RFC 7230 token：header 名允许的字符集（比环境变量名宽，含 `-` `.` `_`）。 */
const HEADER_LINES = { label: "请求头", keyPattern: /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u };

/** `名称=值` 逐行解析（MCP 环境变量 / 请求头输入；非法行直接抛错，由调用方兜住）。 */
function parseKeyValueLines(value: string, rules: { label: string; keyPattern: RegExp }): Record<string, string> | undefined {
  const entries = value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error(`${rules.label}格式无效：${line}，应为 名称=值`);
    const key = line.slice(0, separator).trim();
    const entryValue = line.slice(separator + 1).trim();
    if (!rules.keyPattern.test(key)) throw new Error(`${rules.label}名称无效：${key}`);
    return [key, entryValue] as const;
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** 反向：配置里的键值对 → 表单的多行文本（编辑回填）。 */
function formatKeyValueLines(entries: Record<string, string> | undefined): string {
  return Object.entries(entries ?? {}).map(([key, value]) => `${key}=${value}`).join("\n");
}
