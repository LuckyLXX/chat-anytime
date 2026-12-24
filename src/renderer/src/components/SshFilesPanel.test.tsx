// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshEventData, SshRemoteEntry } from "../../../shared/protocol";
import { inferEditorLanguage } from "./SshFileEditorModal";
import { SshFilesPanel } from "./SshFilesPanel";

/**
 * 结构钩子契约（公开主题 API）+ 两条行为回归。
 *
 * 钩子（`data-pane="ssh-files"` 与 `data-control` 里的 ssh-upload / ssh-download /
 * ssh-transfer-cancel）是**公开主题 API**（见 AGENTS.md / docs/theme-guide.md 与
 * pidesktop-theme-creator 的校验清单），五处镜像文档与这里必须一致。
 *
 * 行为回归：
 * ① 传输完成后刷新**当前目录**——`sftp.list` 的 `path` 缺省值是远端 home，裸调
 *    `list()` 会让用户「在指定目录上传完文件后自动跳回根目录」（用户 2026-11-02 报）。
 * ② 多选下载：ctrl 点选多个文件后一次 `sftp.download` 带多个 remotePaths。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = "/home/pi";

function entry(name: string, kind: SshRemoteEntry["kind"], size = 0): SshRemoteEntry {
  return { name, kind, size, sizeText: kind === "directory" ? "-" : `${size} B`, mtimeText: "2026-01-01 00:00", mtimeMs: 1 };
}

const tree: Record<string, SshRemoteEntry[]> = {
  [HOME]: [entry("app", "directory"), entry("notes.txt", "file", 1024)],
  [`${HOME}/app`]: [entry("logs", "directory"), entry("server.js", "file", 2048), entry("README.md", "file", 512)]
};

let container: HTMLDivElement;
let root: Root;
let listener: ((event: SshEventData) => void) | undefined;
let errors: string[];
/** 拖入文件 → 磁盘路径的映射（模拟 webUtils.getPathForFile：只有真磁盘文件才有路径）。 */
let pathsByFileName: Record<string, string>;
/** 抛异常的取路径实现（模拟 webUtils 对非磁盘来源抛错），用于钉住 try/catch 不崩。 */
let throwOnPathFor: boolean;

const ssh = vi.fn(async (command: { type: string; path?: string; content?: string; force?: boolean; expectedSize?: number }) => {
  if (command.type === "sftp.list") {
    const target = command.path ?? HOME;
    return { kind: "sftp-listing", path: target, home: HOME, entries: tree[target] ?? [] };
  }
  if (command.type === "sftp.read-text") {
    return {
      kind: "sftp-text",
      path: command.path ?? `${HOME}/notes.txt`,
      content: "line1\nline2\n",
      size: 12,
      mtimeMs: 1_700_000_000_000,
      permissions: "-rw-r--r--",
      eol: "lf" as const
    };
  }
  if (command.type === "sftp.write-text") {
    return {
      kind: "sftp-text-saved",
      path: command.path ?? `${HOME}/notes.txt`,
      size: (command.content ?? "").length,
      mtimeMs: 1_700_000_060_000,
      permissions: "-rw-r--r--"
    };
  }
  return { kind: "void" };
});

beforeEach(() => {
  window.localStorage?.removeItem?.("pidesktop.sshFilesFollowTerminal");
  ssh.mockClear();
  listener = undefined;
  errors = [];
  throwOnPathFor = false;
  pathsByFileName = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  Object.defineProperty(window, "piDesktop", {
    configurable: true,
    writable: true,
    value: {
      ssh,
      onSshData: (_id: string, fn: typeof listener) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
      chooseSshUploadFiles: async () => [] as string[],
      revealInExplorer: async () => undefined,
      // Electron 32+ 已移除 File.path，拖入文件只能经 preload 的 webUtils.getPathForFile 取路径。
      getPathForFile: (file: File) => {
        if (throwOnPathFor) throw new Error("not a disk file");
        return pathsByFileName[file.name] ?? "";
      }
    }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as { piDesktop?: unknown }).piDesktop;
  vi.unstubAllGlobals();
});

async function mount(workspace: string | undefined = "D:/ws"): Promise<void> {
  await act(async () => root.render(<SshFilesPanel terminalId="t" workspace={workspace} onError={(message) => { errors.push(message); }} />));
}

function row(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>(".ssh-files-row")].find((element) => element.dataset.name === name);
  if (!found) throw new Error(`找不到行：${name}`);
  return found;
}

function click(element: Element, init: MouseEventInit = {}): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
}

describe("SshFilesPanel theme hooks", () => {
  it("carries the public theme hooks for the remote file drawer", () => {
    const markup = renderToStaticMarkup(<SshFilesPanel terminalId="ssh-1" workspace="D:/ws" onError={() => {}} />);
    // data-pane 契约
    expect(markup).toContain('data-pane="ssh-files"');
    // 控件钩子契约（首屏必须在，否则主题选择器挂不上）
    for (const control of ["ssh-upload", "ssh-download"]) {
      expect(markup).toContain(`data-control="${control}"`);
    }
    // 类名骨架：面包屑/列头/列表（主题可用 .ssh-files-* / .ssh-transfer-* 命中）
    expect(markup).toContain("ssh-files-toolbar");
    expect(markup).toContain("ssh-files-columns");
    expect(markup).toContain("ssh-files-list");
  });

  it("renders the download action disabled until a file is selected", () => {
    const markup = renderToStaticMarkup(<SshFilesPanel terminalId="ssh-1" workspace="D:/ws" onError={() => {}} />);
    // 未选中文件时下载必须禁用（没有明确目标就不该能点）
    expect(markup).toMatch(/data-control="ssh-download"[^>]*disabled/u);
    // 上传不依赖选中项（首屏目录未就绪时才禁用，那只是为了 remoteDir 不是空串）
    expect(markup).toContain('data-control="ssh-upload"');
  });

  it("renders the drawer without a workspace so the panel itself never crashes", () => {
    const markup = renderToStaticMarkup(<SshFilesPanel terminalId="ssh-1" onError={() => {}} />);
    expect(markup).toContain('data-pane="ssh-files"');
  });
});

describe("SshFilesPanel 行为回归", () => {
  it("传输完成后刷新的是当前目录，不会跳回远端 home", async () => {
    await mount();
    // 首屏在 home，双击进入 app
    act(() => {
      row("app").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await act(async () => {});
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: `${HOME}/app` });

    // 上传完成事件（终态）触发刷新 —— 修的正是这里：必须是 /home/pi/app，不是 home
    act(() => {
      listener?.({ type: "transfer", terminalId: "t", transferId: "ui-upload-1", direction: "upload", name: "server.js", state: "done", transferred: 2048, total: 2048 });
    });
    await act(async () => {});
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: `${HOME}/app` });
  });

  it("多选后一次下载带上全部选中文件的远端路径（目录不参与）", async () => {
    await mount();
    act(() => {
      row("app").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await act(async () => {});
    click(row("server.js"));
    // ctrl 点第二行 → 两个文件都选中
    click(row("README.md"), { ctrlKey: true });
    // 目录不参与下载
    click(row("logs"), { ctrlKey: true });
    const download = container.querySelector<HTMLButtonElement>('[data-control="ssh-download"]')!;
    expect(download.disabled).toBe(false);
    click(download);
    await act(async () => {});
    expect(ssh).toHaveBeenCalledWith({
      type: "sftp.download",
      terminalId: "t",
      transferId: expect.stringMatching(/^ui-download-/u),
      remotePaths: [`${HOME}/app/server.js`, `${HOME}/app/README.md`],
      workspace: "D:/ws"
    });
  });

  it("Backspace 回上一级，Ctrl+A 全选（键盘可达）", async () => {
    await mount();
    act(() => {
      row("app").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await act(async () => {});
    const list = container.querySelector<HTMLDivElement>(".ssh-files-list")!;
    act(() => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    expect([...container.querySelectorAll(".ssh-files-row.selected")].length).toBe(3);
    act(() => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    });
    await act(async () => {});
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: HOME });
  });
});

describe("SshFilesPanel 拖入上传", () => {
  async function drop(files: File[]): Promise<void> {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } });
    act(() => {
      container.querySelector<HTMLDivElement>(".ssh-files")!.dispatchEvent(event);
    });
    await act(async () => {});
  }

  it("拖入磁盘文件：经 getPathForFile 取到路径并发起 sftp.upload（Electron 32+ 已无 File.path）", async () => {
    await mount();
    await act(async () => {});
    pathsByFileName = { "本地笔记.txt": "D:/桌面/本地笔记.txt" };
    await drop([new File(["hello"], "本地笔记.txt", { type: "text/plain" })]);

    expect(ssh).toHaveBeenCalledWith({
      type: "sftp.upload",
      terminalId: "t",
      transferId: expect.stringMatching(/^ui-upload-/u),
      remoteDir: HOME,
      localPaths: ["D:/桌面/本地笔记.txt"]
    });
    expect(errors).toEqual([]);
  });

  it("多文件拖入：有路径的照传，没有磁盘路径的（剪贴板位图等）被跳过而不是整批报错了事", async () => {
    await mount();
    await act(async () => {});
    pathsByFileName = { "a.txt": "D:/桌面/a.txt", "b.txt": "D:/桌面/b.txt" };
    await drop([
      new File(["a"], "a.txt", { type: "text/plain" }),
      new File(["x"], "剪贴板图片.png", { type: "image/png" }),
      new File(["b"], "b.txt", { type: "text/plain" })
    ]);

    expect(ssh).toHaveBeenCalledWith(expect.objectContaining({
      type: "sftp.upload",
      localPaths: ["D:/桌面/a.txt", "D:/桌面/b.txt"]
    }));
    expect(errors).toEqual([]);
  });

  it("一个都取不到路径：只提示改用上传按钮，不发空上传", async () => {
    await mount();
    await act(async () => {});
    await drop([new File(["x"], "剪贴板图片.png", { type: "image/png" })]);

    expect(ssh).not.toHaveBeenCalledWith(expect.objectContaining({ type: "sftp.upload" }));
    expect(errors).toEqual(["未能读取拖入文件的本地路径，请改用上方「上传」按钮选择文件"]);
  });

  it("getPathForFile 抛错：当作无路径处理，不让抽屉崩掉", async () => {
    await mount();
    await act(async () => {});
    throwOnPathFor = true;
    await drop([new File(["x"], "外部.txt", { type: "text/plain" })]);

    expect(ssh).not.toHaveBeenCalledWith(expect.objectContaining({ type: "sftp.upload" }));
    expect(errors).toEqual(["未能读取拖入文件的本地路径，请改用上方「上传」按钮选择文件"]);
  });
});

describe("SshFilesPanel 地址栏、右键菜单、导航历史与终端目录联动", () => {
  it("点击地址栏编辑按钮可直接输入路径并支持 ~ 展开与 Escape 取消，输错路径不清空现有目录", async () => {
    await mount();
    await act(async () => {});
    // 点编辑按钮进入输入框
    const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label="编辑路径"]')!;
    click(editBtn);
    const input = container.querySelector<HTMLInputElement>(".ssh-files-path-input")!;
    expect(input).not.toBeNull();
    expect(input.value).toBe(HOME);

    // Escape 退出不发请求
    const callsBeforeEsc = ssh.mock.calls.length;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector(".ssh-files-path-input")).toBeNull();
    expect(ssh.mock.calls.length).toBe(callsBeforeEsc);

    // 再次进入并输入 ~/app 回车跳转
    click(container.querySelector<HTMLButtonElement>('button[aria-label="编辑路径"]')!);
    const input2 = container.querySelector<HTMLInputElement>(".ssh-files-path-input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input2, "~/app");
      input2.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input2.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: `${HOME}/app` });

    // 后退 / 前进按钮生效
    const backBtn = container.querySelector<HTMLButtonElement>('button[aria-label="后退"]')!;
    expect(backBtn.disabled).toBe(false);
    await act(async () => { backBtn.click(); });
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: HOME });
    const forwardBtn = container.querySelector<HTMLButtonElement>('button[aria-label="前进"]')!;
    expect(forwardBtn.disabled).toBe(false);
    await act(async () => { forwardBtn.click(); });
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: `${HOME}/app` });

    // 跳转到不存在目录抛错时保留已有列表（不清空）
    ssh.mockImplementationOnce(async () => { throw new Error("路径不存在"); });
    click(container.querySelector<HTMLButtonElement>('button[aria-label="编辑路径"]')!);
    const input3 = container.querySelector<HTMLInputElement>(".ssh-files-path-input")!;
    act(() => {
      setter.call(input3, "/no/such/dir");
      input3.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input3.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(errors.at(-1)).toContain("路径不存在");
    expect(container.querySelectorAll(".ssh-files-row").length).toBe(3);
  });

  it("右键行菜单支持在终端进入目录、重命名与删除，空白右键支持新建文件夹", async () => {
    const sentToTerminal: string[] = [];
    await act(async () => {
      root.render(
        <SshFilesPanel
          terminalId="t"
          workspace="D:/ws"
          onTerminalInput={(data) => sentToTerminal.push(data)}
          onError={(message) => { errors.push(message); }}
        />
      );
    });
    await act(async () => {});

    // 右键目录行 → 在终端中进入此目录（菜单必须 portal 到 document.body，不被预览面板 transform/overflow 裁切）
    act(() => {
      row("app").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 60 }));
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    const cdItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("在终端中进入此目录"));
    expect(cdItem).toBeDefined();
    click(cdItem!);
    expect(sentToTerminal).toEqual([`cd ${HOME}/app\r`]);

    // 右键文件行 → 重命名弹窗提交
    act(() => {
      row("notes.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 60 }));
    });
    const renameItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("重命名"));
    expect(renameItem).toBeDefined();
    click(renameItem!);
    const dialogInput = document.body.querySelector<HTMLInputElement>(".permission-dialog input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(dialogInput, "notes-v2.txt");
      dialogInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      dialogInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(ssh).toHaveBeenCalledWith({
      type: "sftp.rename",
      terminalId: "t",
      from: `${HOME}/notes.txt`,
      to: `${HOME}/notes-v2.txt`
    });

    // 右键空白处 → 新建文件夹
    act(() => {
      container.querySelector(".ssh-files-list")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 90 }));
    });
    const mkdirItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("新建文件夹"));
    expect(mkdirItem).toBeDefined();
    click(mkdirItem!);
    const dirInput = document.body.querySelector<HTMLInputElement>(".permission-dialog input")!;
    act(() => {
      setter.call(dirInput, "releases");
      dirInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      dirInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(ssh).toHaveBeenCalledWith({
      type: "sftp.mkdir",
      terminalId: "t",
      path: `${HOME}/releases`
    });

    // 右键文件行 → 删除确认
    act(() => {
      row("notes.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 60 }));
    });
    const deleteItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("删除"));
    expect(deleteItem).toBeDefined();
    click(deleteItem!);
    const confirmBtn = document.body.querySelector<HTMLButtonElement>(".permission-dialog .danger-button")!;
    await act(async () => { confirmBtn.click(); });
    expect(ssh).toHaveBeenCalledWith({
      type: "sftp.delete",
      terminalId: "t",
      paths: [`${HOME}/notes.txt`]
    });
  });

  it("终端目录联动默认开启（pwd / cd 自动切目录），关闭跟随后不再自动跳转", async () => {
    await act(async () => {
      root.render(<SshFilesPanel terminalId="t" workspace="D:/ws" onError={(message) => { errors.push(message); }} />);
    });
    await act(async () => {});
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t" });

    // 终端输入 pwd 输出 /home/pi/app → SFTP 自动跳转
    await act(async () => {
      root.render(
        <SshFilesPanel
          terminalId="t"
          workspace="D:/ws"
          terminalCwd={{ path: `${HOME}/app`, seq: 1, force: true }}
          onError={(message) => { errors.push(message); }}
        />
      );
    });
    await act(async () => {});
    expect(ssh).toHaveBeenLastCalledWith({ type: "sftp.list", terminalId: "t", path: `${HOME}/app` });

    // 关闭跟随终端按钮后，新终端目录更新不再自动跳转
    const followBtn = container.querySelector<HTMLButtonElement>('button[aria-label="关闭跟随终端目录"]')!;
    click(followBtn);
    const callsBefore = ssh.mock.calls.length;
    await act(async () => {
      root.render(
        <SshFilesPanel
          terminalId="t"
          workspace="D:/ws"
          terminalCwd={{ path: HOME, seq: 2, force: true }}
          onError={(message) => { errors.push(message); }}
        />
      );
    });
    await act(async () => {});
    expect(ssh.mock.calls.length).toBe(callsBefore);
  });

  it("支持按文件名实时过滤当前目录", async () => {
    await mount();
    await act(async () => {});
    click(container.querySelector<HTMLButtonElement>('button[aria-label="过滤文件"]')!);
    const filterInput = container.querySelector<HTMLInputElement>(".ssh-files-filter-input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(filterInput, "notes");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([...container.querySelectorAll<HTMLButtonElement>(".ssh-files-row")].map((el) => el.dataset.name)).toEqual(["notes.txt"]);
  });

  it("右键文件菜单提供「编辑」选项，弹出居中大浮窗支持编辑保存、贴靠切换与未保存确认", async () => {
    const dockEl = document.createElement("div");
    document.body.append(dockEl);
    try {
      await act(async () => {
        root.render(
          <SshFilesPanel
            terminalId="t"
            hostName="prod-web-01"
            workspace="D:/ws"
            editorDockContainer={dockEl}
            onError={(message) => { errors.push(message); }}
          />
        );
      });
      await act(async () => {});

      // 右键目录：不应显示「编辑」
      act(() => {
        row("app").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
      });
      const dirMenuLabels = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((el) => el.textContent ?? "");
      expect(dirMenuLabels.some((text) => text.startsWith("编辑"))).toBe(false);

      // 右键普通文件：顶部显示「编辑」，点击后弹出居中模态编辑窗口
      act(() => {
        row("notes.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
      });
      const editItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("编辑"));
      expect(editItem).toBeDefined();
      await act(async () => { editItem!.click(); });
      await act(async () => {});

      expect(ssh).toHaveBeenCalledWith({ type: "sftp.read-text", terminalId: "t", path: `${HOME}/notes.txt` });
      const modal = document.body.querySelector(".ssh-editor-window.is-modal");
      expect(modal).not.toBeNull();
      expect(modal!.textContent).toContain("prod-web-01");

      // 修改内容后出现未保存徽标，点保存发 sftp.write-text 并刷新目录
      const textarea = modal!.querySelector<HTMLTextAreaElement>(".ssh-editor-textarea")!;
      expect(textarea.value).toBe("line1\nline2\n");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      act(() => {
        setter.call(textarea, "line1-updated\nline2\n");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(modal!.querySelector(".ssh-editor-dirty")).not.toBeNull();

      const saveBtn = modal!.querySelector<HTMLButtonElement>(".ssh-editor-save-btn")!;
      await act(async () => { saveBtn.click(); });
      expect(ssh).toHaveBeenCalledWith({
        type: "sftp.write-text",
        terminalId: "t",
        path: `${HOME}/notes.txt`,
        content: "line1-updated\nline2\n",
        eol: "lf",
        expectedMtimeMs: 1_700_000_000_000,
        expectedSize: 12
      });
      expect(modal!.querySelector(".ssh-editor-dirty")).toBeNull();

      // 一键切到「贴靠右侧」模式，编辑器挂载进 dockEl（不遮挡左侧 AI 对话）
      const dockBtn = modal!.querySelector<HTMLButtonElement>('button[aria-label="贴靠到右侧"]')!;
      click(dockBtn);
      expect(dockEl.querySelector(".ssh-editor-window.is-docked")).not.toBeNull();
      expect(document.body.querySelector(".ssh-editor-backdrop")).toBeNull();

      // 有未保存改动时关闭弹出确认框
      const dockedTextarea = dockEl.querySelector<HTMLTextAreaElement>(".ssh-editor-textarea")!;
      act(() => {
        setter.call(dockedTextarea, "unsaved-change");
        dockedTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      click(dockEl.querySelector<HTMLButtonElement>('button[aria-label="关闭编辑器"]')!);
      expect(dockEl.querySelector('[role="alertdialog"]')).not.toBeNull();
      click(dockEl.querySelector<HTMLButtonElement>('[role="alertdialog"] .danger-button')!);
      expect(dockEl.querySelector(".ssh-editor-window")).toBeNull();
    } finally {
      dockEl.remove();
    }
  });

  it("按远端文件名与内容合理推断语法高亮语言", () => {
    expect(inferEditorLanguage("/etc/nginx/conf.d/api.conf", "server {\n  listen 80;\n}")).toBe("nginx");
    expect(inferEditorLanguage("/etc/sysctl.conf", "net.ipv4.ip_forward = 1")).toBe("ini");
    expect(inferEditorLanguage("/app/.env.production")).toBe("properties");
    expect(inferEditorLanguage("/app/Dockerfile.prod")).toBe("dockerfile");
    expect(inferEditorLanguage("/app/deploy.sh")).toBe("bash");
    expect(inferEditorLanguage("/app/docker-compose.yml")).toBe("yaml");
  });
});
