import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi
} from "lucide-react";
import { DEFAULT_REMOTE_LAN_PORT, clampRemoteLanPort } from "../../shared/remote";
import type { RemoteBridgeSettings } from "../../shared/protocol";
import { useDesktopStore } from "./store";

function nextRequestId(): string {
  return `remote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function RemoteMobileSettings(): ReactNode {
  const settings = useDesktopStore((state) => state.settings);
  const remoteStatus = useDesktopStore((state) => state.remoteStatus);
  const remoteSave = useDesktopStore((state) => state.remoteSave);

  const saved: RemoteBridgeSettings = settings.remote ?? {
    enabled: false,
    lanPort: DEFAULT_REMOTE_LAN_PORT,
    deviceId: "",
    e2ee: true
  };

  const [enabled, setEnabled] = useState(saved.enabled);
  const [lanPort, setLanPort] = useState(String(saved.lanPort || DEFAULT_REMOTE_LAN_PORT));
  const [relayUrl, setRelayUrl] = useState(saved.relayUrl ?? "");
  const [desktopName, setDesktopName] = useState(saved.desktopName ?? "");
  const [e2ee, setE2ee] = useState(saved.e2ee !== false);
  const [relayAccessKey, setRelayAccessKey] = useState("");
  const [pendingRequestId, setPendingRequestId] = useState<string>();
  const [copiedUri, setCopiedUri] = useState(false);
  const [copiedLan, setCopiedLan] = useState(false);

  const copyUriTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyLanTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setEnabled(saved.enabled);
    setLanPort(String(saved.lanPort || DEFAULT_REMOTE_LAN_PORT));
    setRelayUrl(saved.relayUrl ?? "");
    setDesktopName(saved.desktopName ?? "");
    setE2ee(saved.e2ee !== false);
  }, [saved.enabled, saved.lanPort, saved.relayUrl, saved.desktopName, saved.e2ee]);

  useEffect(() => {
    void window.piDesktop.send({ type: "remote.status" });
  }, []);

  useEffect(() => () => {
    if (copyUriTimerRef.current) clearTimeout(copyUriTimerRef.current);
    if (copyLanTimerRef.current) clearTimeout(copyLanTimerRef.current);
  }, []);

  const pairingUri = remoteStatus?.pairingUri;
  const qrSvg = remoteStatus?.pairingQrSvg ?? "";
  const clients = remoteStatus?.clients ?? [];
  const saveReceipt = remoteSave && pendingRequestId === remoteSave.requestId ? remoteSave : undefined;

  const savedLanPort = clampRemoteLanPort(saved.lanPort || DEFAULT_REMOTE_LAN_PORT);
  const isDirty =
    enabled !== saved.enabled ||
    clampRemoteLanPort(lanPort) !== savedLanPort ||
    relayUrl.trim() !== (saved.relayUrl ?? "").trim() ||
    desktopName.trim() !== (saved.desktopName ?? "").trim() ||
    e2ee !== (saved.e2ee !== false) ||
    relayAccessKey.trim().length > 0;

  function handleSave(): void {
    const reqId = nextRequestId();
    setPendingRequestId(reqId);
    const payload: RemoteBridgeSettings = {
      enabled,
      lanPort: clampRemoteLanPort(lanPort),
      deviceId: saved.deviceId || `pc-${Math.random().toString(36).slice(2, 10)}`,
      e2ee,
      ...(relayUrl.trim() ? { relayUrl: relayUrl.trim() } : {}),
      ...(desktopName.trim() ? { desktopName: desktopName.trim() } : {})
    };
    void window.piDesktop.send({
      type: "remote.settings.save",
      requestId: reqId,
      remote: payload,
      ...(relayAccessKey.trim() ? { relayAccessKey: relayAccessKey.trim() } : {})
    });
    setRelayAccessKey("");
  }

  function handleReset(): void {
    setEnabled(saved.enabled);
    setLanPort(String(saved.lanPort || DEFAULT_REMOTE_LAN_PORT));
    setRelayUrl(saved.relayUrl ?? "");
    setDesktopName(saved.desktopName ?? "");
    setE2ee(saved.e2ee !== false);
    setRelayAccessKey("");
  }

  function handleRotateToken(): void {
    const reqId = nextRequestId();
    setPendingRequestId(reqId);
    void window.piDesktop.send({ type: "remote.token.rotate", requestId: reqId });
  }

  async function handleCopyUri(): Promise<void> {
    if (!pairingUri) return;
    try {
      await navigator.clipboard.writeText(pairingUri);
      setCopiedUri(true);
      if (copyUriTimerRef.current) clearTimeout(copyUriTimerRef.current);
      copyUriTimerRef.current = setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      // Clipboard write may fail if window lacks focus; ignore silently.
    }
  }

  const lanUrls = remoteStatus?.lanUrls ?? [];
  const primaryLanUrl = lanUrls[0] ?? "";
  const lanDisplayText = remoteStatus?.lanListening
    ? (lanUrls.join(" , ") || "监听中")
    : (remoteStatus?.lanError ? `监听失败：${remoteStatus.lanError}` : "未监听");

  async function handleCopyLanUrl(): Promise<void> {
    if (!primaryLanUrl) return;
    try {
      await navigator.clipboard.writeText(primaryLanUrl);
      setCopiedLan(true);
      if (copyLanTimerRef.current) clearTimeout(copyLanTimerRef.current);
      copyLanTimerRef.current = setTimeout(() => setCopiedLan(false), 1800);
    } catch {
      // Clipboard write may fail if window lacks focus; ignore silently.
    }
  }

  const headBadge = remoteStatus?.lanError
    ? { text: "监听异常", tone: "error" as const }
    : remoteStatus?.lanListening
      ? { text: "监听中", tone: "ok" as const }
      : { text: "未启用", tone: "off" as const };

  const relayBadge = remoteStatus?.relayState === "connected"
    ? { text: "已连接", tone: "ok" as const }
    : remoteStatus?.relayState === "connecting"
      ? { text: "连接中…", tone: "busy" as const }
      : remoteStatus?.relayState === "error"
        ? { text: "连接失败", tone: "error" as const }
        : { text: "未配置", tone: "off" as const };

  const relayConfigured = Boolean(relayUrl.trim() || saved.relayUrl);

  return (
    <div className="resource-page remote-mobile-page" data-pane="remote-mobile-settings">
      <header className="resource-page-head">
        <div className="resource-page-title">
          <div className="remote-mobile-title-row">
            <strong>移动端远程</strong>
            <span className={`im-channel-badge im-channel-badge-${headBadge.tone}`}>
              {headBadge.text}
            </span>
          </div>
          <small>
            同一局域网直连优先，外出自动切换云服务器哑中转；仅桥接远程观察与审批，不抢占桌面焦点。
          </small>
        </div>
        <div className="resource-page-actions">
          <label className="remote-mobile-head-switch">
            <span>启用远程服务</span>
            <input
              type="checkbox"
              className="remote-mobile-switch"
              data-control="remote-mobile-enable"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
          </label>
        </div>
      </header>

      <div className="resource-page-body remote-mobile-body">
        <div className="remote-mobile-columns">
          <div className="remote-mobile-main">
            <section className="resource-card">
              <div className="resource-card-head">
                <span className="resource-card-title">
                  <Wifi size={14} />
                  <strong>连接与网络</strong>
                </span>
                <small>局域网直连与云端 Relay 中转通道</small>
              </div>
              <div className="resource-card-body">
                <div className="remote-mobile-field-row">
                  <label className="remote-mobile-field">
                    <span>电脑显示名称（可选）</span>
                    <input
                      type="text"
                      value={desktopName}
                      onChange={(e) => setDesktopName(e.target.value)}
                      placeholder="留空则使用本机主机名"
                    />
                  </label>
                  <label className="remote-mobile-field">
                    <span>局域网端口</span>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={lanPort}
                      onChange={(e) => setLanPort(e.target.value)}
                    />
                  </label>
                </div>

                <div className="remote-mobile-field">
                  <span>本机局域网 WS 地址</span>
                  <div className="remote-mobile-endpoint-box">
                    <span
                      className={`remote-mobile-dot ${
                        remoteStatus?.lanListening ? "ok" : remoteStatus?.lanError ? "error" : ""
                      }`}
                    />
                    <span
                      className={`remote-mobile-endpoint-code ${
                        remoteStatus?.lanError ? "error" : remoteStatus?.lanListening ? "" : "muted"
                      }`}
                      title={lanDisplayText}
                    >
                      {lanDisplayText}
                    </span>
                    {remoteStatus?.lanListening && primaryLanUrl ? (
                      <button
                        type="button"
                        className="remote-mobile-copy-btn"
                        onClick={() => void handleCopyLanUrl()}
                      >
                        {copiedLan ? <Check size={12} /> : <Copy size={12} />}
                        {copiedLan ? "已复制" : "复制"}
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="remote-mobile-divider" />

                <label className="remote-mobile-field">
                  <span className="remote-mobile-field-label-row">
                    <span>公网中转 Relay 地址（WSS，可选）</span>
                    <span className={`im-channel-badge im-channel-badge-${relayBadge.tone}`}>
                      {relayBadge.text}
                    </span>
                  </span>
                  <input
                    type="text"
                    value={relayUrl}
                    onChange={(e) => setRelayUrl(e.target.value)}
                    placeholder="例如 wss://relay.example.com/ws"
                  />
                </label>

                {remoteStatus?.relayState === "error" && remoteStatus.relayError ? (
                  <p className="remote-mobile-inline-error">Relay 错误：{remoteStatus.relayError}</p>
                ) : null}

                <label className="remote-mobile-field">
                  <span>Relay 接入密钥（可选）</span>
                  <input
                    type="password"
                    value={relayAccessKey}
                    onChange={(e) => setRelayAccessKey(e.target.value)}
                    placeholder={
                      saved.relayAccessKeyConfigured
                        ? "已配置（留空保留原密钥）"
                        : "如 Relay 开启了 RELAY_ACCESS_KEY 请填写"
                    }
                  />
                </label>
              </div>
            </section>

            <section className="resource-card">
              <div className="resource-card-head">
                <span className="resource-card-title">
                  <ShieldCheck size={14} />
                  <strong>安全与配对</strong>
                </span>
                <small>端到端加密与访问凭证管理</small>
              </div>
              <div className="resource-card-body">
                <label className="remote-mobile-switch-row">
                  <span className="remote-mobile-switch-icon">
                    <Lock size={14} />
                  </span>
                  <span className="remote-mobile-switch-copy">
                    <strong>应用层端到端加密（AES-256-GCM）</strong>
                    <small>开启后远程消息在本地加解密，云中转服务器不可见明文</small>
                  </span>
                  <input
                    type="checkbox"
                    className="remote-mobile-switch"
                    checked={e2ee}
                    onChange={(e) => setE2ee(e.target.checked)}
                  />
                </label>

                <div className="remote-mobile-action-row">
                  <span className="remote-mobile-switch-icon">
                    <KeyRound size={14} />
                  </span>
                  <span className="remote-mobile-switch-copy">
                    <strong>配对凭证（Token）</strong>
                    <small>轮换后将生成新的二维码，旧设备需重新扫码绑定</small>
                  </span>
                  <button
                    type="button"
                    className="secondary-button remote-mobile-compact-btn"
                    onClick={handleRotateToken}
                  >
                    <RefreshCw size={12} />
                    刷新配对 Token
                  </button>
                </div>
              </div>
            </section>

            <section className="resource-card">
              <div className="resource-card-head">
                <span className="resource-card-title">
                  <Smartphone size={14} />
                  <strong>已连接设备</strong>
                </span>
                <span className="remote-mobile-count">{clients.length}</span>
              </div>
              <div className="resource-card-body">
                {clients.length > 0 ? (
                  <div className="remote-mobile-client-list">
                    {clients.map((client) => (
                      <div key={`${client.clientId}-${client.connectedAt}`} className="remote-mobile-client-row">
                        <span className="remote-mobile-client-name">
                          <Smartphone size={13} />
                          <span>{client.clientName}</span>
                        </span>
                        <span
                          className={`im-channel-badge im-channel-badge-${
                            client.channel === "lan" ? "ok" : "busy"
                          }`}
                        >
                          {client.channel === "lan" ? "LAN 直连" : "Relay 中转"}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="remote-mobile-empty">暂无在线手机设备 · 使用 Catmobile 扫码即可连接</p>
                )}
              </div>
            </section>
          </div>

          <aside className="resource-card remote-mobile-qr-card">
            <div className="resource-card-head">
              <span className="resource-card-title">
                <QrCode size={14} />
                <strong>Catmobile 扫码绑定</strong>
              </span>
            </div>
            <div className="remote-mobile-qr-body">
              {qrSvg ? (
                <div
                  className="remote-mobile-qr-frame"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
              ) : (
                <div className="remote-mobile-qr-empty">
                  <QrCode size={24} />
                  <span>开启远程服务并保存后生成配对二维码</span>
                </div>
              )}

              <div className="remote-mobile-qr-tags">
                <span className={`remote-mobile-tag ${remoteStatus?.lanListening ? "ok" : ""}`}>
                  LAN
                </span>
                <span
                  className={`remote-mobile-tag ${
                    remoteStatus?.relayState === "connected"
                      ? "ok"
                      : relayConfigured
                        ? "accent"
                        : ""
                  }`}
                >
                  Relay
                </span>
                <span className={`remote-mobile-tag ${e2ee ? "accent" : ""}`}>
                  AES-GCM
                </span>
              </div>

              <p className="remote-mobile-qr-hint">
                包含 LAN 地址、Relay 地址与加密密钥，在手机端扫码或粘贴链接即可绑定。
              </p>

              <button
                type="button"
                className="secondary-button remote-mobile-qr-copy"
                disabled={!pairingUri}
                onClick={() => void handleCopyUri()}
              >
                {copiedUri ? <Check size={13} /> : <Copy size={13} />}
                {copiedUri ? "已复制配对链接" : "复制配对链接"}
              </button>
            </div>
          </aside>
        </div>
      </div>

      <footer className="remote-mobile-footer">
        <span
          className={`remote-mobile-footer-status ${
            saveReceipt
              ? saveReceipt.ok
                ? "ok"
                : "error"
              : isDirty
                ? "dirty"
                : ""
          }`}
        >
          {saveReceipt ? (
            <>
              {saveReceipt.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              <span>{saveReceipt.message}</span>
            </>
          ) : isDirty ? (
            <span>有未保存的更改，点击右侧「保存并应用」生效</span>
          ) : saved.enabled && remoteStatus?.lanListening ? (
            <span>远程服务运行中 · 端口 {savedLanPort}</span>
          ) : (
            <span>远程服务当前未启用</span>
          )}
        </span>

        <div className="remote-mobile-footer-actions">
          {isDirty ? (
            <button type="button" className="ghost-button" onClick={handleReset}>
              还原
            </button>
          ) : null}
          <button type="button" className="primary-button" onClick={handleSave}>
            保存并应用
          </button>
        </div>
      </footer>
    </div>
  );
}
