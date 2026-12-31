import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  FolderOpen,
  GitBranch,
  KeyRound,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Webhook
} from "lucide-react";
import type {
  AccessMode,
  WebhookAuthMode,
  WebhookDeliveryMode,
  WebhookDeliveryStatus,
  WebhookHost,
  WebhookProvider,
  WebhookRule
} from "../../shared/protocol";
import {
  defaultAuthModeForProvider,
  WEBHOOK_DEFAULT_DEBOUNCE_SECONDS,
  WEBHOOK_DEFAULT_HOST,
  WEBHOOK_DEFAULT_PORT,
  webhookPathForRule
} from "../../shared/webhook";
import { useDesktopStore } from "./store";
import "./webhook-settings.css";

function nextRequestId(prefix = "wh"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function generateRandomSecret(bytes = 24): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join("");
}

function splitCsv(text: string): string[] {
  return text
    .split(/[,，\n]/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

interface RuleDraft {
  isNew: boolean;
  id: string;
  name: string;
  enabled: boolean;
  provider: WebhookProvider;
  authMode: WebhookAuthMode;
  secretConfigured: boolean;
  secretInput: string;
  events: string[];
  branchesText: string;
  repoFilter: string;
  ignoreText: string;
  deliveryMode: WebhookDeliveryMode;
  routeId: string;
  workspace: string;
  agentId: string;
  accessMode: AccessMode;
  autoFetchWorktree: boolean;
  debounceSeconds: string;
  cooldownSeconds: string;
  respectQuietHours: boolean;
  instruction: string;
}

function createEmptyDraft(): RuleDraft {
  return {
    isNew: true,
    id: `gitee-review-${Math.random().toString(36).slice(2, 6)}`,
    name: "Gitee 代码审查",
    enabled: true,
    provider: "gitee",
    authMode: "gitee-sign",
    secretConfigured: false,
    secretInput: generateRandomSecret(24),
    events: ["push", "merge_request"],
    branchesText: "main, release/*",
    repoFilter: "",
    ignoreText: "[skip ai], [skip review]",
    deliveryMode: "personal-main",
    routeId: "",
    workspace: "",
    agentId: "",
    accessMode: "read-only",
    autoFetchWorktree: true,
    debounceSeconds: String(WEBHOOK_DEFAULT_DEBOUNCE_SECONDS),
    cooldownSeconds: "0",
    respectQuietHours: false,
    instruction: ""
  };
}

function ruleToDraft(rule: WebhookRule): RuleDraft {
  return {
    isNew: false,
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    provider: rule.provider,
    authMode: rule.authMode,
    secretConfigured: Boolean(rule.secretConfigured),
    secretInput: "",
    events: rule.events && rule.events.length > 0 ? [...rule.events] : ["push", "merge_request"],
    branchesText: (rule.branches ?? []).join(", "),
    repoFilter: rule.repoFilter ?? "",
    ignoreText: (rule.ignorePatterns ?? []).join(", "),
    deliveryMode: rule.deliveryMode,
    routeId: rule.routeId ?? "",
    workspace: rule.workspace ?? "",
    agentId: rule.agentId ?? "",
    accessMode: rule.accessMode,
    autoFetchWorktree: rule.autoFetchWorktree !== false,
    debounceSeconds: String(rule.debounceSeconds ?? WEBHOOK_DEFAULT_DEBOUNCE_SECONDS),
    cooldownSeconds: String(rule.cooldownSeconds ?? 0),
    respectQuietHours: rule.respectQuietHours === true,
    instruction: rule.instruction ?? ""
  };
}

const DELIVERY_STATUS_META: Record<WebhookDeliveryStatus, { label: string; tone: "ok" | "off" | "warn" | "error" }> = {
  accepted: { label: "已派发", tone: "ok" },
  ping: { label: "测试通过", tone: "ok" },
  filtered: { label: "已过滤", tone: "off" },
  duplicate: { label: "重复跳过", tone: "off" },
  rejected: { label: "鉴权拒绝", tone: "error" },
  error: { label: "解析错误", tone: "error" }
};

const EVENT_OPTIONS = [
  { id: "push", label: "Push（推送）" },
  { id: "merge_request", label: "PR / MR（合并请求）" },
  { id: "note", label: "评论（Note）" },
  { id: "tag", label: "Tag 推送" }
] as const;

export function WebhookSettings(): ReactNode {
  const settings = useDesktopStore((state) => state.settings);
  const webhookConfig = useDesktopStore((state) => state.webhookConfig);
  const webhookStatus = useDesktopStore((state) => state.webhookStatus);
  const webhookDeliveries = useDesktopStore((state) => state.webhookDeliveries);
  const webhookOp = useDesktopStore((state) => state.webhookOp);

  const savedConfig = webhookConfig ?? {
    enabled: false,
    host: WEBHOOK_DEFAULT_HOST,
    port: WEBHOOK_DEFAULT_PORT,
    rules: []
  };

  const [enabled, setEnabled] = useState(savedConfig.enabled);
  const [host, setHost] = useState<WebhookHost>(savedConfig.host);
  const [port, setPort] = useState(String(savedConfig.port || WEBHOOK_DEFAULT_PORT));
  const [draft, setDraft] = useState<RuleDraft | undefined>(undefined);
  const [pendingReqId, setPendingReqId] = useState<string>();
  const [copiedKey, setCopiedKey] = useState<string>();

  useEffect(() => {
    setEnabled(savedConfig.enabled);
    setHost(savedConfig.host);
    setPort(String(savedConfig.port || WEBHOOK_DEFAULT_PORT));
  }, [savedConfig.enabled, savedConfig.host, savedConfig.port]);

  useEffect(() => {
    void window.piDesktop.send({ type: "webhook.status" });
  }, []);

  const routes = settings.personal?.routes ?? [];
  const agents = useMemo(() => (settings.agents ?? []).filter((agent) => !agent.archived), [settings.agents]);
  const receipt = webhookOp && pendingReqId && webhookOp.requestId === pendingReqId ? webhookOp : undefined;

  const baseEndpoint = useMemo(() => {
    if (webhookStatus?.lanEndpoints?.length) return webhookStatus.lanEndpoints[0]!;
    if (webhookStatus?.endpoint) return webhookStatus.endpoint;
    const p = Number(port) || WEBHOOK_DEFAULT_PORT;
    return `http://${host === "0.0.0.0" ? "<本机内网IP>" : "127.0.0.1"}:${p}`;
  }, [webhookStatus, host, port]);

  const headBadge = webhookStatus?.error
    ? { text: "监听异常", tone: "error" as const }
    : webhookStatus?.listening
      ? { text: `监听中 :${webhookStatus.port}`, tone: "ok" as const }
      : enabled
        ? { text: "待保存启动", tone: "warn" as const }
        : { text: "未启用", tone: "off" as const };

  function copyText(key: string, text: string): void {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? undefined : cur)), 1800);
    });
  }

  function handleSaveGateway(): void {
    const reqId = nextRequestId("gw");
    setPendingReqId(reqId);
    const parsedPort = Number(port);
    void window.piDesktop.send({
      type: "webhook.gateway.save",
      requestId: reqId,
      enabled,
      host,
      port: Number.isSafeInteger(parsedPort) ? parsedPort : WEBHOOK_DEFAULT_PORT
    });
  }

  async function handleChooseWorkspace(): Promise<void> {
    const picked = await window.piDesktop.chooseWorkspace();
    if (picked) setDraft((cur) => (cur ? { ...cur, workspace: picked } : cur));
  }

  function handleSaveRule(): void {
    if (!draft) return;
    const cleanId = draft.id.trim();
    if (!/^[A-Za-z0-9_-]{1,48}$/u.test(cleanId)) {
      return;
    }
    const reqId = nextRequestId("rule");
    setPendingReqId(reqId);
    const branches = splitCsv(draft.branchesText);
    const ignorePatterns = splitCsv(draft.ignoreText);
    const parsedDebounce = Number(draft.debounceSeconds);
    const parsedCooldown = Number(draft.cooldownSeconds);
    const normalizedCooldown = Number.isFinite(parsedCooldown) ? Math.max(0, Math.min(86_400, Math.round(parsedCooldown))) : 0;
    const rule: WebhookRule = {
      id: cleanId,
      name: draft.name.trim() || cleanId,
      enabled: draft.enabled,
      provider: draft.provider,
      authMode: draft.authMode,
      ...(draft.secretConfigured ? { secretConfigured: true } : {}),
      ...(draft.events.length > 0 ? { events: draft.events } : {}),
      ...(branches.length > 0 ? { branches } : {}),
      ...(ignorePatterns.length > 0 ? { ignorePatterns } : {}),
      ...(draft.repoFilter.trim() ? { repoFilter: draft.repoFilter.trim() } : {}),
      deliveryMode: draft.deliveryMode,
      ...(draft.routeId ? { routeId: draft.routeId } : {}),
      ...(draft.workspace.trim() ? { workspace: draft.workspace.trim() } : {}),
      ...(draft.agentId ? { agentId: draft.agentId } : {}),
      accessMode: draft.accessMode,
      autoFetchWorktree: draft.autoFetchWorktree,
      debounceSeconds: Number.isFinite(parsedDebounce) ? Math.max(0, Math.min(120, Math.round(parsedDebounce))) : WEBHOOK_DEFAULT_DEBOUNCE_SECONDS,
      ...(normalizedCooldown > 0 ? { cooldownSeconds: normalizedCooldown } : {}),
      ...(draft.respectQuietHours ? { respectQuietHours: true } : {}),
      ...(draft.instruction.trim() ? { instruction: draft.instruction.trim() } : {})
    };
    void window.piDesktop.send({
      type: "webhook.rule.save",
      requestId: reqId,
      rule,
      ...(draft.secretInput.trim() ? { secret: draft.secretInput.trim() } : {})
    });
    setDraft(undefined);
  }

  function handleDeleteRule(ruleId: string): void {
    const reqId = nextRequestId("del");
    setPendingReqId(reqId);
    void window.piDesktop.send({ type: "webhook.rule.delete", requestId: reqId, ruleId });
    if (draft?.id === ruleId) setDraft(undefined);
  }

  function handleSimulate(ruleId: string, eventType: "push" | "merge_request"): void {
    const reqId = nextRequestId("sim");
    setPendingReqId(reqId);
    void window.piDesktop.send({ type: "webhook.simulate", requestId: reqId, ruleId, eventType });
  }

  function handleRedeliver(deliveryId: string): void {
    const reqId = nextRequestId("replay");
    setPendingReqId(reqId);
    void window.piDesktop.send({ type: "webhook.redeliver", requestId: reqId, deliveryId });
  }

  return (
    <div className="resource-page webhook-settings-page" data-pane="webhook-settings">
      <header className="resource-page-head">
        <div className="resource-page-title">
          <div className="webhook-title-row">
            <strong>Webhook 触发器</strong>
            <span className={`im-channel-badge im-channel-badge-${headBadge.tone}`}>{headBadge.text}</span>
          </div>
          <small>
            接收内网 Gitee / GitHub / GitLab 等推送与 PR 通知，由个人总控分析并自动派发给指定助手与工作区（支持独立只读 Worktree 拉取审查，零干扰主工作区）。
          </small>
        </div>
        <div className="resource-page-actions">
          <label className="webhook-head-switch">
            <span>启用 Webhook 网关</span>
            <input
              type="checkbox"
              className="webhook-switch"
              data-control="webhook-gateway-enable"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
          </label>
        </div>
      </header>

      <div className="resource-page-body webhook-settings-body">
        {receipt && (
          <div className={`webhook-banner ${receipt.ok ? "ok" : "error"}`}>
            <span>{receipt.message}</span>
          </div>
        )}
        {webhookStatus?.error && (
          <div className="webhook-banner error">
            <span>网关异常：{webhookStatus.error}</span>
          </div>
        )}
        {!settings.personal?.enabled && (
          <div className="webhook-banner warn">
            <span>提示：个人总控模式当前未开启；如需由总控智能分析并分配工作，请先在「个人总控」页启用（或将规则投递模式设为「直连后台助手」）。</span>
          </div>
        )}

        {/* 网关监听配置卡片 */}
        <section className="resource-card">
          <div className="resource-card-head">
            <span className="resource-card-title">
              <Webhook size={14} />
              <strong>监听网关配置</strong>
            </span>
            <small>单端口按 /webhooks/&lt;规则ID&gt; 区分多个仓库；对外暴露 0.0.0.0 时强制校验密钥</small>
          </div>
          <div className="resource-card-body webhook-grid-form">
            <div className="webhook-form-row">
              <label className="webhook-field">
                <span>监听地址</span>
                <select value={host} onChange={(e) => setHost(e.target.value as WebhookHost)}>
                  <option value="127.0.0.1">仅本机（127.0.0.1 · 本地或反向代理）</option>
                  <option value="0.0.0.0">局域网内网可访问（0.0.0.0 · 需配合密钥）</option>
                </select>
              </label>
              <label className="webhook-field">
                <span>监听端口</span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
              <button type="button" className="primary-button webhook-btn-field" onClick={handleSaveGateway}>
                <Save size={13} />
                <span>保存并应用</span>
              </button>
            </div>

            {webhookStatus?.listening && (
              <div className="webhook-endpoints-box">
                <span className="webhook-dot" />
                <span>接入基地址：</span>
                <code>{webhookStatus.endpoint}</code>
                {webhookStatus.lanEndpoints.map((lanUrl) => (
                  <button
                    key={lanUrl}
                    type="button"
                    className="secondary-button webhook-copy-chip"
                    onClick={() => copyText(lanUrl, lanUrl)}
                    title="复制局域网接入地址"
                  >
                    {copiedKey === lanUrl ? <Check size={12} /> : <Copy size={12} />}
                    <span>{lanUrl}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 规则列表 */}
        <section className="resource-card">
          <div className="resource-card-head">
            <span className="resource-card-title">
              <GitBranch size={14} />
              <strong>Webhook 规则（{savedConfig.rules.length}）</strong>
            </span>
            <button
              type="button"
              className="primary-button webhook-btn-sm"
              data-control="webhook-add-rule"
              onClick={() => setDraft(createEmptyDraft())}
            >
              <Plus size={13} />
              <span>新建规则</span>
            </button>
          </div>

          <div className="resource-card-body">
            {savedConfig.rules.length === 0 && !draft ? (
              <div className="webhook-empty">
                <p>尚未配置 Webhook 规则。点击右上角「新建规则」，即可快速接入内网 Gitee 推送 / PR 代码审查。</p>
              </div>
            ) : (
              <div className="webhook-rule-list">
                {savedConfig.rules.map((rule) => {
                  const fullUrl = `${baseEndpoint}${webhookPathForRule(rule.id)}`;
                  const boundRoute = routes.find((r) => r.id === rule.routeId);
                  const boundAgent = agents.find((a) => a.id === rule.agentId);
                  return (
                    <div key={rule.id} className={`webhook-rule-item ${rule.enabled ? "" : "disabled"}`}>
                      <div className="webhook-rule-head">
                        <div className="webhook-rule-title">
                          <strong>{rule.name}</strong>
                          <span className="webhook-tag">{rule.provider.toUpperCase()}</span>
                          <span className="webhook-tag">
                            {rule.deliveryMode === "personal-main"
                              ? "总控主线分析"
                              : rule.deliveryMode === "personal-silent"
                                ? "总控静默分诊"
                                : "直连后台助手"}
                          </span>
                          <span className="webhook-tag">{rule.accessMode}</span>
                          {rule.secretConfigured && (
                            <span className="webhook-tag ok">
                              <ShieldCheck size={11} /> 已配密钥
                            </span>
                          )}
                        </div>
                        <div className="webhook-rule-actions">
                          <button
                            type="button"
                            className="secondary-button webhook-btn-sm"
                            title="复制完整 Webhook URL（填到 Gitee 后台）"
                            onClick={() => copyText(`url:${rule.id}`, fullUrl)}
                          >
                            {copiedKey === `url:${rule.id}` ? <Check size={12} /> : <Copy size={12} />}
                            <span>复制 URL</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-button webhook-btn-sm"
                            title="发送一条本地模拟 Push 事件测试总控分诊"
                            onClick={() => handleSimulate(rule.id, "push")}
                          >
                            <Play size={12} />
                            <span>模拟 Push</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-button webhook-btn-sm"
                            onClick={() => setDraft(ruleToDraft(rule))}
                          >
                            <Pencil size={12} />
                            <span>编辑</span>
                          </button>
                          <button
                            type="button"
                            className="ghost-button danger webhook-btn-icon"
                            title="删除此规则"
                            onClick={() => handleDeleteRule(rule.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <div className="webhook-rule-meta">
                        <code>POST {fullUrl}</code>
                        <span>分支：{rule.branches?.length ? rule.branches.join(", ") : "全部"}</span>
                        {boundRoute && <span>路由：{boundRoute.name}</span>}
                        {rule.workspace && <span>工作区：{rule.workspace}</span>}
                        {boundAgent && <span>推荐助手：{boundAgent.name}</span>}
                        <span>隔离拉取：{rule.autoFetchWorktree ? "开启（独立只读 Worktree）" : "关闭"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 规则编辑器 */}
            {draft && (
              <div className="webhook-editor" data-control="webhook-rule-editor">
                <div className="webhook-editor-head">
                  <strong>{draft.isNew ? "新建 Webhook 规则" : `编辑规则：${draft.name}`}</strong>
                  <label className="webhook-head-switch">
                    <span>启用此规则</span>
                    <input
                      type="checkbox"
                      className="webhook-switch"
                      checked={draft.enabled}
                      onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                    />
                  </label>
                </div>

                <div className="webhook-form-grid">
                  <label className="webhook-field">
                    <span>规则 ID（路径标识，字母/数字/-/_）</span>
                    <input
                      type="text"
                      value={draft.id}
                      disabled={!draft.isNew}
                      onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                      placeholder="例如 gitee-order-svc"
                    />
                  </label>
                  <label className="webhook-field">
                    <span>规则名称</span>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="例如 订单服务 Gitee 审查"
                    />
                  </label>
                  <label className="webhook-field">
                    <span>代码仓库 / 平台类型</span>
                    <select
                      value={draft.provider}
                      onChange={(e) => {
                        const nextProvider = e.target.value as WebhookProvider;
                        setDraft({
                          ...draft,
                          provider: nextProvider,
                          authMode: defaultAuthModeForProvider(nextProvider)
                        });
                      }}
                    >
                      <option value="gitee">Gitee（码云 / 内网企业版）</option>
                      <option value="github">GitHub / Gitea / Forgejo</option>
                      <option value="gitlab">GitLab</option>
                      <option value="generic">通用 JSON Webhook</option>
                    </select>
                  </label>
                  <label className="webhook-field">
                    <span>鉴权方式</span>
                    <select
                      value={draft.authMode}
                      onChange={(e) => setDraft({ ...draft, authMode: e.target.value as WebhookAuthMode })}
                    >
                      <option value="gitee-sign">Gitee 签名密钥（Timestamp + HMAC-SHA256，推荐）</option>
                      <option value="token">Token / Gitee 密码 / GitLab Token</option>
                      <option value="hmac-sha256">HMAC-SHA256（X-Hub-Signature-256）</option>
                      <option value="none">无鉴权（仅 127.0.0.1 本地允许）</option>
                    </select>
                  </label>
                </div>

                {draft.authMode !== "none" && (
                  <div className="webhook-secret-row">
                    <label className="webhook-field" style={{ flex: 1 }}>
                      <span className="webhook-field-label">
                        <KeyRound size={12} />
                        <span>密钥 / 密码（加密存入系统凭据库；留空保持已保存密钥不变）</span>
                      </span>
                      <input
                        type="text"
                        value={draft.secretInput}
                        onChange={(e) => setDraft({ ...draft, secretInput: e.target.value })}
                        placeholder={draft.secretConfigured ? "已保存密钥（填写新值可覆盖）" : "输入或生成 Webhook 密钥"}
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary-button webhook-btn-field"
                      onClick={() => setDraft({ ...draft, secretInput: generateRandomSecret(24) })}
                    >
                      <span>生成密钥</span>
                    </button>
                    {draft.secretInput && (
                      <button
                        type="button"
                        className="secondary-button webhook-btn-field"
                        onClick={() => copyText("draft-secret", draft.secretInput)}
                      >
                        {copiedKey === "draft-secret" ? <Check size={13} /> : <Copy size={13} />}
                        <span>复制</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="webhook-events-block">
                  <span className="webhook-events-label">监听事件</span>
                  <div className="webhook-events-chips">
                    {EVENT_OPTIONS.map((opt) => {
                      const checked = draft.events.includes(opt.id);
                      return (
                        <label key={opt.id} className={`webhook-event-chip ${checked ? "checked" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...draft.events, opt.id]
                                : draft.events.filter((item) => item !== opt.id);
                              setDraft({ ...draft, events: next });
                            }}
                          />
                          <span>{opt.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="webhook-form-grid">
                  <label className="webhook-field">
                    <span>分支过滤（逗号分隔，支持 * 通配；留空=全部）</span>
                    <input
                      type="text"
                      value={draft.branchesText}
                      onChange={(e) => setDraft({ ...draft, branchesText: e.target.value })}
                      placeholder="main, release/*, feat/*"
                    />
                  </label>
                  <label className="webhook-field">
                    <span>仓库名过滤（可选，子串或通配符）</span>
                    <input
                      type="text"
                      value={draft.repoFilter}
                      onChange={(e) => setDraft({ ...draft, repoFilter: e.target.value })}
                      placeholder="例如 pay/order-svc"
                    />
                  </label>
                  <label className="webhook-field">
                    <span>忽略关键词（逗号分隔）</span>
                    <input
                      type="text"
                      value={draft.ignoreText}
                      onChange={(e) => setDraft({ ...draft, ignoreText: e.target.value })}
                      placeholder="[skip ai], [skip review]"
                    />
                  </label>
                  <label className="webhook-field">
                    <span>同分支连推防抖合并（秒，0=关闭）</span>
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={draft.debounceSeconds}
                      onChange={(e) => setDraft({ ...draft, debounceSeconds: e.target.value })}
                    />
                  </label>
                  <label className="webhook-field">
                    <span>同指纹事件冷却抑制（秒，0=关闭）</span>
                    <input
                      type="number"
                      min={0}
                      max={86400}
                      value={draft.cooldownSeconds}
                      onChange={(e) => setDraft({ ...draft, cooldownSeconds: e.target.value })}
                    />
                  </label>
                </div>

                <div className="webhook-form-grid">
                  <label className="webhook-field">
                    <span>总控处理模式</span>
                    <select
                      value={draft.deliveryMode}
                      onChange={(e) => setDraft({ ...draft, deliveryMode: e.target.value as WebhookDeliveryMode })}
                    >
                      <option value="personal-main">交给个人总控主线分析并派单（推荐）</option>
                      <option value="personal-silent">总控静默分诊（不刷主线，仅汇报 Review 结论）</option>
                      <option value="direct">跳过总控首轮分析，直连后台助手</option>
                    </select>
                  </label>
                  <label className="webhook-field">
                    <span>后台执行权限上限</span>
                    <select
                      value={draft.accessMode}
                      onChange={(e) => setDraft({ ...draft, accessMode: e.target.value as AccessMode })}
                    >
                      <option value="read-only">只读审查（read-only · 推荐用于 Code Review）</option>
                      <option value="ask">关键操作需确认（ask）</option>
                      <option value="workspace">工作区内可写（workspace）</option>
                      <option value="full">完全访问（full）</option>
                    </select>
                  </label>
                  <label className="webhook-field">
                    <span>绑定总控项目路由（可选）</span>
                    <select
                      value={draft.routeId}
                      onChange={(e) => setDraft({ ...draft, routeId: e.target.value })}
                    >
                      <option value="">自动按仓库名匹配总控路由表</option>
                      {routes.map((route) => (
                        <option key={route.id} value={route.id}>
                          {route.name}（{route.workspace}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="webhook-field">
                    <span>默认推荐助手（可选）</span>
                    <select
                      value={draft.agentId}
                      onChange={(e) => setDraft({ ...draft, agentId: e.target.value })}
                    >
                      <option value="">由总控按路由或能力自动选择</option>
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="webhook-secret-row">
                  <label className="webhook-field" style={{ flex: 1 }}>
                    <span>显式目标工作区路径（可选；留空优先取命中路由的工作区）</span>
                    <input
                      type="text"
                      value={draft.workspace}
                      onChange={(e) => setDraft({ ...draft, workspace: e.target.value })}
                      placeholder="例如 D:\work\order-svc"
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-button webhook-btn-field"
                    onClick={() => void handleChooseWorkspace()}
                  >
                    <FolderOpen size={13} />
                    <span>选择目录</span>
                  </button>
                </div>

                <label className="webhook-switch-card">
                  <span className="webhook-switch-copy">
                    <strong>自动 git fetch 并使用独立只读 Worktree 快照</strong>
                    <small>任务启动前静默拉取远端目标提交到隔离目录审查，绝不触碰主工作区当前分支与未提交修改，结束后自动清理</small>
                  </span>
                  <input
                    type="checkbox"
                    className="webhook-switch"
                    checked={draft.autoFetchWorktree}
                    onChange={(e) => setDraft({ ...draft, autoFetchWorktree: e.target.checked })}
                  />
                </label>

                <label className="webhook-switch-card">
                  <span className="webhook-switch-copy">
                    <strong>免打扰时段自动静默降噪（防骚扰漏斗）</strong>
                    <small>在个人总控免打扰时段内，常规/P1 事件静默归入后台分诊或收件箱；仅 P0/critical 紧急告警直通打断</small>
                  </span>
                  <input
                    type="checkbox"
                    className="webhook-switch"
                    checked={draft.respectQuietHours}
                    onChange={(e) => setDraft({ ...draft, respectQuietHours: e.target.checked })}
                  />
                </label>

                <label className="webhook-field">
                  <span>给总控的分诊 / Review 补充指令（可选）</span>
                  <textarea
                    rows={3}
                    value={draft.instruction}
                    onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
                    placeholder="例如：优先审查数据库事务、并发锁、鉴权与边界条件；只改注释或文档则跳过；前端目录变动派前端助手，后端变动派后端架构助手。"
                  />
                </label>

                <div className="webhook-editor-footer">
                  <button type="button" className="secondary-button webhook-btn-field" onClick={() => setDraft(undefined)}>
                    取消
                  </button>
                  <button type="button" className="primary-button webhook-btn-field" data-control="webhook-save-rule" onClick={handleSaveRule}>
                    <Save size={13} />
                    <span>保存规则</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 投递历史与一键重放 */}
        <section className="resource-card">
          <div className="resource-card-head">
            <span className="resource-card-title">
              <RefreshCw size={14} />
              <strong>近期投递记录（{webhookDeliveries.length}）</strong>
            </span>
            <button
              type="button"
              className="secondary-button webhook-btn-sm"
              onClick={() => void window.piDesktop.send({ type: "webhook.deliveries", limit: 50 })}
            >
              <RefreshCw size={12} />
              <span>刷新</span>
            </button>
          </div>
          <div className="resource-card-body">
            {webhookDeliveries.length === 0 ? (
              <div className="webhook-empty">
                <p>暂无投递记录。在 Gitee 仓库 Webhook 后台点一次「测试」，或点击规则上的「模拟 Push」即可在此查看记录与一键重放。</p>
              </div>
            ) : (
              <div className="webhook-delivery-list">
                {webhookDeliveries.map((item) => {
                  const meta = DELIVERY_STATUS_META[item.status] ?? { label: item.status, tone: "off" as const };
                  const timeStr = new Date(item.receivedAt).toLocaleString("zh-CN", { hour12: false });
                  return (
                    <div key={item.id} className="webhook-delivery-item">
                      <div className="webhook-delivery-main">
                        <div className="webhook-delivery-head">
                          <span className={`im-channel-badge im-channel-badge-${meta.tone}`}>{meta.label}</span>
                          <strong>{item.ruleName}</strong>
                          <span className="webhook-delivery-time">{timeStr}</span>
                          <span className="webhook-tag">HTTP {item.httpStatus}</span>
                        </div>
                        <div className="webhook-delivery-desc">
                          {item.summary || `${item.provider} · ${item.rawEvent}`}
                          {item.reason ? ` — ${item.reason}` : ""}
                        </div>
                      </div>
                      {item.payloadPath && (
                        <button
                          type="button"
                          className="secondary-button webhook-btn-sm"
                          title="使用落盘的原始载荷重新触发总控分诊"
                          onClick={() => handleRedeliver(item.id)}
                        >
                          <RotateCcw size={12} />
                          <span>重放</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
