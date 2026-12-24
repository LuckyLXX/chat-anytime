import { ArrowLeft, ChevronRight, MessageSquare, Radio, Smartphone, Webhook } from "lucide-react";
import type { ReactNode } from "react";
import { WEBHOOK_DEFAULT_PORT } from "../../shared/webhook";
import { ImChannelSettings } from "./ImChannelSettings";
import { RemoteMobileSettings } from "./RemoteMobileSettings";
import { WebhookSettings } from "./WebhookSettings";
import type { ConnectionDetailId } from "./lib/settings-nav";
import { useDesktopStore } from "./store";

export interface ConnectionsSettingsProps {
  detail?: ConnectionDetailId;
  onSelectDetail(next?: ConnectionDetailId): void;
}

interface ConnectionCardInfo {
  id: ConnectionDetailId;
  title: string;
  description: string;
  icon: typeof MessageSquare;
  enabled: boolean;
  tone: "online" | "warning" | "offline";
  statusLabel: string;
  metrics: string[];
}

const CONNECTION_LABELS: Record<ConnectionDetailId, string> = {
  im: "消息通道",
  webhooks: "Webhook 触发器",
  remote: "移动端远程"
};

/**
 * 外部连接聚合中心（3 合 1 状态卡墙 + 原地钻取）。
 * 钻取态直接原样挂载原有 ImChannelSettings / WebhookSettings / RemoteMobileSettings，零功能删减。
 */
export function ConnectionsSettings({ detail, onSelectDetail }: ConnectionsSettingsProps): ReactNode {
  const settings = useDesktopStore((state) => state.settings);
  const imStatus = useDesktopStore((state) => state.imStatus);
  const webhookConfig = useDesktopStore((state) => state.webhookConfig);
  const webhookStatus = useDesktopStore((state) => state.webhookStatus);
  const remoteStatus = useDesktopStore((state) => state.remoteStatus);

  const imChannels = settings.im?.channels ?? [];
  const imEnabled = settings.im?.enabled === true;
  const imConnectedCount = imStatus?.channels.filter((item) => item.state === "connected").length ?? 0;
  const imTone: ConnectionCardInfo["tone"] = !imEnabled
    ? "offline"
    : imConnectedCount > 0
      ? "online"
      : "warning";
  const imStatusLabel = !imEnabled
    ? "未启用"
    : imConnectedCount > 0
      ? `${imConnectedCount} 路在线`
      : imChannels.length > 0
        ? "已启用 · 等待连接"
        : "已启用 · 待添加通道";

  const webhookEnabled = webhookConfig?.enabled === true;
  const webhookActiveRules = (webhookConfig?.rules ?? []).filter((rule) => rule.enabled).length;
  const webhookRunning = webhookStatus?.listening === true;
  const webhookTone: ConnectionCardInfo["tone"] = !webhookEnabled
    ? "offline"
    : webhookRunning
      ? "online"
      : "warning";
  const webhookStatusLabel = !webhookEnabled
    ? "未启用"
    : webhookRunning
      ? `监听中 · ${webhookActiveRules} 条规则`
      : "已启用 · 未监听";

  const remoteEnabled = settings.remote?.enabled === true;
  const remoteClients = remoteStatus?.clients?.length ?? 0;
  const remoteTone: ConnectionCardInfo["tone"] = !remoteEnabled
    ? "offline"
    : remoteStatus?.relayState === "connected" || remoteStatus?.lanListening
      ? "online"
      : "warning";
  const remoteStatusLabel = !remoteEnabled
    ? "未启用"
    : remoteClients > 0
      ? `${remoteClients} 台设备在线`
      : remoteStatus?.lanListening
        ? "局域网监听中"
        : "已启用 · 待连接";

  const cards: ConnectionCardInfo[] = [
    {
      id: "im",
      title: "消息通道（IM）",
      description: "接入飞书长连接机器人或自定义内网消息桥接通道，支持一人一会话与总控自动回报。",
      icon: MessageSquare,
      enabled: imEnabled,
      tone: imTone,
      statusLabel: imStatusLabel,
      metrics: [
        `已配通道：${imChannels.length}`,
        `在线：${imConnectedCount}`
      ]
    },
    {
      id: "webhooks",
      title: "Webhook 触发器",
      description: "接收内网 Gitee / GitHub / GitLab 推送与 PR 通知，交由个人总控派发只读审查。",
      icon: Webhook,
      enabled: webhookEnabled,
      tone: webhookTone,
      statusLabel: webhookStatusLabel,
      metrics: [
        `端口：${webhookConfig?.port ?? WEBHOOK_DEFAULT_PORT}`,
        `启用规则：${webhookActiveRules}`
      ]
    },
    {
      id: "remote",
      title: "移动端 E2EE 远程",
      description: "通过局域网或中继服务器扫码配对，端到端加密在手机端实时查看会话与审批权限。",
      icon: Smartphone,
      enabled: remoteEnabled,
      tone: remoteTone,
      statusLabel: remoteStatusLabel,
      metrics: [
        `已配对：${remoteClients}`,
        `E2EE：${settings.remote?.e2ee === false ? "关闭" : "开启"}`
      ]
    }
  ];

  const enabledCount = cards.filter((card) => card.enabled).length;

  if (detail) {
    return (
      <div className="connections-drill-page">
        <div className="connections-drill-bar">
          <button
            type="button"
            className="secondary-button compact-button"
            onClick={() => onSelectDetail(undefined)}
          >
            <ArrowLeft size={13} />
            <span>外部连接</span>
          </button>
          <ChevronRight size={12} className="connections-drill-sep" aria-hidden="true" />
          <div className="settings-subtabs compact" role="tablist" aria-label="切换外部连接配置">
            {(["im", "webhooks", "remote"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={detail === id}
                className={`settings-subtab${detail === id ? " active" : ""}`}
                onClick={() => onSelectDetail(id)}
              >
                {CONNECTION_LABELS[id]}
              </button>
            ))}
          </div>
        </div>
        <div className="connections-drill-body">
          {detail === "im" ? <ImChannelSettings /> : detail === "webhooks" ? <WebhookSettings /> : <RemoteMobileSettings />}
        </div>
      </div>
    );
  }

  return (
    <div className="connections-hub">
      <div className="connections-summary-banner">
        <span className={`connections-summary-icon${enabledCount > 0 ? " is-online" : ""}`}>
          <Radio size={16} />
        </span>
        <div className="connections-summary-copy">
          <strong>外部触达总览：{enabledCount} / {cards.length} 类连接已启用</strong>
          <p>一处查看飞书、Webhook 审查网关与手机远程在线状态，点击卡片进入完整配置。</p>
        </div>
      </div>

      <div className="connections-card-grid">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.id}
              type="button"
              className="connections-card"
              onClick={() => onSelectDetail(card.id)}
            >
              <div className="connections-card-head">
                <span className="connections-card-icon">
                  <Icon size={16} />
                </span>
                <div className="connections-card-titles">
                  <strong>{card.title}</strong>
                  <span className={`connections-card-status tone-${card.tone}`}>
                    <i aria-hidden="true" />
                    {card.statusLabel}
                  </span>
                </div>
              </div>
              <p className="connections-card-desc">{card.description}</p>
              <div className="connections-card-metrics">
                {card.metrics.map((metric) => (
                  <span key={metric}>{metric}</span>
                ))}
              </div>
              <div className="connections-card-foot">
                <span>配置</span>
                <ChevronRight size={14} />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
