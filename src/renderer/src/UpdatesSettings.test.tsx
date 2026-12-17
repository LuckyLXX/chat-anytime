// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntranetUpdateState, RuntimeCommand } from "../../shared/protocol";
import { UpdateInstallDialog } from "./components/UpdateInstallDialog";
import { overlayLayersOpen } from "./lib/overlay-layers";
import { UpdatesSettings } from "./UpdatesSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeState(overrides: Partial<IntranetUpdateState> = {}): IntranetUpdateState {
  return {
    config: { baseUrl: "http://10.0.0.9:9000", autoCheck: true },
    checking: false,
    connectionOk: true,
    app: {
      currentVersion: "3.3.0",
      hasUpdate: true,
      status: "idle",
      downloadedBytes: 0,
      totalBytes: 0,
      latest: {
        id: "app340",
        name: "ChatAnyTime Setup 3.4.0.exe",
        size: 130 * 1024 * 1024,
        sha256: "a".repeat(64),
        category: "客户端",
        app: "ChatAnyTime",
        version: "3.4.0",
        note: "新增内网更新"
      }
    },
    runtime: {
      env: {
        installRoot: "C:\\Users\\demo\\AppData\\Local\\ChatAnyTime\\runtime",
        sourceKind: "managed",
        activeVersion: "1.0.0",
        tools: {
          git: { source: "system", version: "git version 2.47.0" },
          bash: { source: "runtime-pack", version: "GNU bash 5.2" },
          python: { source: "runtime-pack", version: "Python 3.12.10" },
          computerUseDeps: { source: "runtime-pack", version: "pywin32 + Pillow + UIA" },
          node: { source: "missing" },
          npm: { source: "missing" }
        }
      },
      hasUpdate: true,
      status: "idle",
      downloadedBytes: 0,
      totalBytes: 0,
      latest: {
        id: "rt110",
        name: "chatanytime-runtime-win-x64-1.1.0.zip",
        size: 92 * 1024 * 1024,
        sha256: "b".repeat(64),
        category: "运行环境",
        app: "ChatAnyTime-Runtime",
        version: "1.1.0",
        note: "升级 Node 22"
      }
    },
    ...overrides
  };
}

let container: HTMLDivElement;
let root: Root;
let sends: RuntimeCommand[];

beforeEach(() => {
  sends = [];
  (window as unknown as Record<string, unknown>).piDesktop = {
    send: vi.fn(async (cmd: RuntimeCommand) => {
      sends.push(cmd);
    })
  };
  useDesktopStore.setState({
    appVersion: "3.3.0",
    intranetUpdate: makeState(),
    intranetUpdateNotice: undefined
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("UpdatesSettings", () => {
  it("挂载时触发环境体检，并能保存 PkgStore 地址与发起主程序/扩展包下载及本地导入", () => {
    act(() => {
      root.render(<UpdatesSettings />);
    });

    expect(sends.some((c) => c.type === "intranet-update.runtime.probe")).toBe(true);
    expect(container.textContent).toContain("系统已安装");
    expect(container.textContent).toContain("扩展包提供");
    expect(container.textContent).toContain("未检测到");

    const urlInput = container.querySelector<HTMLInputElement>('[data-control="updates-url"]');
    expect(urlInput?.value).toBe("http://10.0.0.9:9000");

    const saveBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-save"]');
    act(() => {
      saveBtn?.click();
    });
    expect(sends.some((c) => c.type === "intranet-update.config.save")).toBe(true);

    const appDlBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-app-download"]');
    act(() => {
      appDlBtn?.click();
    });
    expect(sends.some((c) => c.type === "intranet-update.app.download")).toBe(true);

    const rtDlBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-runtime-download"]');
    act(() => {
      rtDlBtn?.click();
    });
    expect(sends.some((c) => c.type === "intranet-update.runtime.download")).toBe(true);

    const rtImpBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-runtime-import"]');
    act(() => {
      rtImpBtn?.click();
    });
    expect(sends.some((c) => c.type === "intranet-update.runtime.import-local")).toBe(true);
  });

  it("主程序安装包就绪后点击「立即重启并更新」下发静默安装命令", () => {
    useDesktopStore.setState({
      intranetUpdate: makeState({
        app: {
          currentVersion: "3.3.0",
          hasUpdate: true,
          status: "ready",
          readyVersion: "3.4.0",
          readyFilePath: "C:\\updates\\ChatAnyTime Setup 3.4.0.exe",
          downloadedBytes: 100,
          totalBytes: 100
        }
      })
    });

    act(() => {
      root.render(<UpdatesSettings />);
    });

    const installBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-app-install"]');
    expect(installBtn).toBeTruthy();
    act(() => {
      installBtn?.click();
    });
    expect(sends).toContainEqual({ type: "intranet-update.app.install", silent: true });
  });

  it("远端存在按组件拆分的子包时，可单独安装缺失组件、一键仅补缺项并单独移除已装组件", () => {
    useDesktopStore.setState({
      intranetUpdate: makeState({
        runtime: {
          env: {
            installRoot: "C:\\Users\\demo\\AppData\\Local\\ChatAnyTime\\runtime",
            sourceKind: "managed",
            activeVersion: "1.0.0",
            activeComponents: {
              python: {
                version: "3.12.10",
                packVersion: "1.0.0",
                sourceKind: "managed",
                dir: "C:\\Users\\demo\\AppData\\Local\\ChatAnyTime\\runtime\\versions\\python-1.0.0"
              }
            },
            tools: {
              git: { source: "system", version: "git version 2.47.0" },
              bash: { source: "system", version: "GNU bash 5.2" },
              python: { source: "runtime-pack", version: "Python 3.12.10" },
              computerUseDeps: { source: "runtime-pack", version: "pywin32 + Pillow + UIA" },
              node: { source: "missing" },
              npm: { source: "missing" }
            }
          },
          hasUpdate: false,
          status: "idle",
          downloadedBytes: 0,
          totalBytes: 0,
          componentLatest: {
            git: { id: "g1", name: "chatanytime-runtime-git-win-x64-1.0.1.zip", size: 42 * 1024 * 1024, sha256: "1".repeat(64), category: "运行环境", app: "ChatAnyTime-Runtime-Git", version: "1.0.1", note: "" },
            python: { id: "p1", name: "chatanytime-runtime-python-win-x64-1.0.0.zip", size: 36 * 1024 * 1024, sha256: "2".repeat(64), category: "运行环境", app: "ChatAnyTime-Runtime-Python", version: "1.0.0", note: "" },
            node: { id: "n1", name: "chatanytime-runtime-node-win-x64-1.0.1.zip", size: 28 * 1024 * 1024, sha256: "3".repeat(64), category: "运行环境", app: "ChatAnyTime-Runtime-Node", version: "1.0.1", note: "" }
          }
        }
      })
    });

    act(() => {
      root.render(<UpdatesSettings />);
    });

    // Git 已由系统提供，不展示单独安装按钮；Node 缺失，展示单独安装按钮
    expect(container.querySelector('[data-runtime-install="git"]')).toBeNull();
    const nodeInstallBtn = container.querySelector<HTMLButtonElement>('[data-runtime-install="node"]');
    expect(nodeInstallBtn?.textContent).toContain("单独安装");
    expect(nodeInstallBtn?.textContent).toContain("28.0 MB");

    act(() => {
      nodeInstallBtn?.click();
    });
    expect(sends).toContainEqual(expect.objectContaining({ type: "intranet-update.runtime.download", components: ["node"] }));

    // 底部汇总主按钮同样只安装缺失的 node，而不拖 git/python
    const smartBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-runtime-download"]');
    expect(smartBtn?.textContent).toContain("Node.js + npm");
    expect(smartBtn?.textContent).toContain("28.0 MB");

    // Python 由用户托管安装，支持单独移除
    const pyRemoveBtn = container.querySelector<HTMLButtonElement>('[data-runtime-remove="python"]');
    expect(pyRemoveBtn).toBeTruthy();
    act(() => {
      pyRemoveBtn?.click();
    });
    expect(sends).toContainEqual(expect.objectContaining({ type: "intranet-update.runtime.remove", component: "python" }));
  });

  it("支持调整后台定时检查频率并在保存配置时持久化", () => {
    act(() => {
      root.render(<UpdatesSettings />);
    });

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="定时检查频率"]');
    expect(select).toBeTruthy();
    expect(select?.value).toBe("240");

    act(() => {
      if (select) {
        select.value = "60";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    const saveBtn = container.querySelector<HTMLButtonElement>('[data-control="updates-save"]');
    act(() => {
      saveBtn?.click();
    });

    expect(sends).toContainEqual(
      expect.objectContaining({
        type: "intranet-update.config.save",
        config: expect.objectContaining({ autoCheck: true, checkIntervalMinutes: 60 })
      })
    );
  });
});

describe("UpdateInstallDialog 自定义更新安装界面", () => {
  it("就绪态展示版本与更新内容、登记原生遮罩，点击按钮触发安装或稍后关闭", () => {
    const onInstall = vi.fn();
    const onLater = vi.fn();
    const onOpenDetails = vi.fn();
    const state = makeState({
      app: {
        currentVersion: "3.5.0",
        hasUpdate: true,
        status: "ready",
        readyVersion: "3.6.0",
        readyFilePath: "C:\\updates\\ChatAnyTime Setup 3.6.0.exe",
        downloadedBytes: 120 * 1024 * 1024,
        totalBytes: 120 * 1024 * 1024,
        latest: {
          id: "app360",
          name: "ChatAnyTime Setup 3.6.0.exe",
          size: 120 * 1024 * 1024,
          sha256: "c".repeat(64),
          category: "客户端",
          app: "ChatAnyTime",
          version: "3.6.0",
          note: "升级定时检查更新与自定义安装体验"
        }
      }
    });

    act(() => {
      root.render(
        <UpdateInstallDialog
          appState={state.app}
          currentVersion="3.5.0"
          onInstall={onInstall}
          onRetryDownload={vi.fn()}
          onLater={onLater}
          onOpenDetails={onOpenDetails}
        />
      );
    });

    expect(overlayLayersOpen()).toBe(true);
    expect(container.textContent).toContain("v3.5.0 → v3.6.0");
    expect(container.textContent).toContain("升级定时检查更新与自定义安装体验");

    const installBtn = container.querySelector<HTMLButtonElement>(".update-install-primary-btn");
    expect(installBtn?.textContent).toContain("立即安装并重启");
    act(() => {
      installBtn?.click();
    });
    expect(onInstall).toHaveBeenCalledTimes(1);

    const detailsBtn = container.querySelector<HTMLButtonElement>(".update-install-details-link");
    act(() => {
      detailsBtn?.click();
    });
    expect(onOpenDetails).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <UpdateInstallDialog
          appState={{ ...state.app, status: "installing" }}
          currentVersion="3.5.0"
          onInstall={onInstall}
          onRetryDownload={vi.fn()}
          onLater={onLater}
          onOpenDetails={onOpenDetails}
        />
      );
    });

    expect(container.textContent).toContain("正在安装 ChatAnyTime v3.6.0");
    expect(container.querySelector(".update-install-close")).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeTruthy();

    act(() => {
      root.unmount();
    });
    expect(overlayLayersOpen()).toBe(false);
  });
});
