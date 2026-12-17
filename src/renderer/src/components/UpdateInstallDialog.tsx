import { ArrowRight, CheckCircle2, HardDriveDownload, RefreshCw, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { useEffect } from "react";
import { formatByteSize, type IntranetUpdateState } from "../../../shared/intranet-update";
import { useOverlayLayer } from "../lib/overlay-layers";
import { BrandMark } from "./BrandMark";

export interface UpdateInstallDialogProps {
  appState: IntranetUpdateState["app"];
  currentVersion: string;
  onInstall: () => void;
  onRetryDownload: () => void;
  onLater: () => void;
  onOpenDetails: () => void;
}

export function UpdateInstallDialog({
  appState,
  currentVersion,
  onInstall,
  onRetryDownload,
  onLater,
  onOpenDetails
}: UpdateInstallDialogProps) {
  useOverlayLayer(true);

  const installing = appState.status === "installing";
  const failed = appState.status === "error" || Boolean(appState.error);
  const targetVersion = appState.readyVersion ?? appState.latest?.version ?? "";
  const releaseNote = appState.latest?.note?.trim();
  const totalBytes = appState.totalBytes || appState.latest?.size || 0;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || installing) return;
      event.preventDefault();
      event.stopPropagation();
      onLater();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [installing, onLater]);

  return (
    <div
      className="modal-backdrop update-install-backdrop"
      role="presentation"
      onClick={() => { if (!installing) onLater(); }}
    >
      <div
        className={`update-install-dialog${installing ? " is-installing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-install-title"
        onClick={(event) => event.stopPropagation()}
      >
        {installing ? (
          <div className="update-install-progress-stage">
            <div className="update-install-brand-halo" aria-hidden="true">
              <BrandMark size={52} />
            </div>
            <h2 id="update-install-title">正在安装 ChatAnyTime v{targetVersion}</h2>
            <p className="update-install-stage-desc">
              应用即将退出并完成一键覆盖安装，更新完成后将自动重新打开。
            </p>
            <div className="update-install-indeterminate-track" role="progressbar" aria-label="正在安装更新">
              <div className="update-install-indeterminate-bar" />
            </div>
            <span className="update-install-stage-meta">
              v{currentVersion} → v{targetVersion} · 会话与设置将完整保留
            </span>
          </div>
        ) : (
          <>
            <header className="update-install-header">
              <div className="update-install-brand">
                <BrandMark size={42} />
                <div className="update-install-brand-copy">
                  <div className="update-install-title-row">
                    <h2 id="update-install-title">
                      {failed ? "更新校验异常" : "新版本已准备就绪"}
                    </h2>
                    {targetVersion && (
                      <span className="update-install-version-badge">
                        v{currentVersion} → v{targetVersion}
                      </span>
                    )}
                  </div>
                  <p>
                    {failed
                      ? "安装包未能通过安装前安全校验，可以重新下载安装包。"
                      : "一键覆盖安装，更新完成后将自动重新启动 ChatAnyTime。"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="update-install-close"
                aria-label="稍后安装"
                onClick={onLater}
              >
                <X size={15} />
              </button>
            </header>

            <div className="update-install-body">
              {failed ? (
                <div className="update-install-error-box" role="alert">
                  <strong>{appState.error || "安装前校验失败"}</strong>
                  <p>请点击下方「重新下载」获取完整安装包，或前往更新设置检查更新源状态。</p>
                </div>
              ) : (
                <>
                  <div className="update-install-verified-card">
                    <div className="update-install-verified-icon" aria-hidden="true">
                      <ShieldCheck size={18} />
                    </div>
                    <div className="update-install-verified-copy">
                      <strong>
                        <CheckCircle2 size={13} />
                        安装包已就绪并通过完整性校验
                      </strong>
                      <small>
                        {totalBytes > 0 ? `安装包大小 ${formatByteSize(totalBytes)} · ` : ""}
                        保留全部本地会话、助手与主题配置
                      </small>
                    </div>
                  </div>

                  {releaseNote && (
                    <section className="update-install-notes" aria-label="本次更新内容">
                      <div className="update-install-notes-head">本次更新内容</div>
                      <p>{releaseNote}</p>
                    </section>
                  )}
                </>
              )}
            </div>

            <footer className="update-install-footer">
              <button
                type="button"
                className="update-install-details-link"
                onClick={onOpenDetails}
              >
                <SlidersHorizontal size={13} />
                查看更新详情
              </button>
              <div className="update-install-footer-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onLater}
                >
                  稍后更新
                </button>
                {failed ? (
                  <button
                    type="button"
                    className="primary-button update-install-primary-btn"
                    onClick={onRetryDownload}
                  >
                    <RefreshCw size={14} />
                    重新下载
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-button update-install-primary-btn"
                    onClick={onInstall}
                  >
                    <HardDriveDownload size={14} />
                    立即安装并重启
                    <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
