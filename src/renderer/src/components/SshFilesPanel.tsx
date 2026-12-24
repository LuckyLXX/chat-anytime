import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FilePenLine,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Link2,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  Upload,
  X
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from "react";
import { createPortal } from "react-dom";
import type { SshEventData, SshRemoteEntry } from "../../../shared/protocol";
import { useOverlayLayer } from "../lib/overlay-layers";
import { quotePosixShellArg, resolveRemotePath } from "../lib/ssh-cwd-tracker";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { SshFileEditorModal } from "./SshFileEditorModal";

/**
 * SSH 远端文件抽屉（寄生在 ssh-terminal 标签内，不是独立 tab）。
 *
 * 核心体验：
 * - 地址栏支持面包屑点击与直接输入（单击空白处 / 点编辑图标 / Ctrl+L / 双击），支持 `~`、相对路径与前进/后退历史；
 * - 终端目录联动（默认开启，可一键暂停）：终端里输入 `pwd`、`cd`、或提示符/OSC 7 目录变化时自动同步 SFTP 目录，
 *   也可从 SFTP 右键「在终端中进入」反向切目录或把文件路径发到终端；
 * - 完整右键菜单 + 远端文件管理：上传、多选下载、新建文件夹、新建空白文件、重命名（F2）、删除（Delete）、复制路径/名称；
 * - 目录快速过滤（Ctrl+F）、隐藏文件切换、拖拽上传（无 500MB 硬上限，流式传输带速率与剩余时间估算）。
 *
 * **刷新路径的两个坑（都踩过，别再改回去）**：
 * ① `sftp.list` 的 `path` **缺省值是远端 home**（见 ssh-sftp.ts 的 `list()`），所以
 *    「刷新」绝不能裸调 `list()` —— 当前目录一律从 `pathRef` 取，`refresh()` 是唯一出口。
 * ② 传输事件订阅的依赖里不能放 `path`（每次进目录都重新订阅），所以路径走 ref 而不是 state 闭包。
 */

export interface SshTerminalCwdSync {
  path: string;
  seq: number;
  force: boolean;
}

interface TransferState {
  transferId: string;
  direction: "upload" | "download";
  name: string;
  transferred: number;
  total: number;
  state: "running" | "done" | "error" | "cancelled";
  /** 实时估算速率（字节/秒），仅 running 时展示。 */
  speedBps?: number;
  error?: string;
  /** done 且下载：工作区相对路径（用于「在文件夹中打开」）。 */
  relativePath?: string;
}

type SortKey = "name" | "size" | "mtime";
type SortDir = "asc" | "desc";

type SshFilesDialog =
  | {
      kind: "prompt";
      title: string;
      label: string;
      placeholder: string;
      initial: string;
      submitLabel: string;
      onSubmit(value: string): Promise<void>;
    }
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmLabel: string;
      onConfirm(): Promise<void>;
    };

const FOLLOW_STORAGE_KEY = "pidesktop.sshFilesFollowTerminal";

function readFollowTerminal(): boolean {
  try {
    const raw = window.localStorage?.getItem(FOLLOW_STORAGE_KEY);
    return raw === "false" ? false : true;
  } catch {
    return true;
  }
}

function writeFollowTerminal(value: boolean): void {
  try {
    window.localStorage?.setItem(FOLLOW_STORAGE_KEY, value ? "true" : "false");
  } catch {
    // 隐私模式或受限环境不影响本次会话切换。
  }
}

function SshFilesDialogView({ dialog, onClose }: { dialog: SshFilesDialog; onClose(): void }): ReactNode {
  const [value, setValue] = useState(dialog.kind === "prompt" ? dialog.initial : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  // 全屏弹层登记：防止内置浏览器原生 WebContentsView 浮在弹窗上方。
  useOverlayLayer(true);

  useEffect(() => {
    if (dialog.kind === "prompt") {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [dialog.kind]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (dialog.kind === "prompt") {
    const submit = (event: FormEvent): void => {
      event.preventDefault();
      const trimmed = value.trim();
      if (!trimmed || busy) return;
      void run(() => dialog.onSubmit(trimmed));
    };
    return (
      <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
        <div className="permission-dialog extension-ui-dialog" role="dialog" aria-modal="true" aria-label={dialog.title} onClick={(event) => event.stopPropagation()}>
          <header><div className="risk-icon"><Pencil size={20} /></div><div><h2>{dialog.title}</h2></div></header>
          <form onSubmit={submit}>
            <div className="field">
              <label>{dialog.label}</label>
              <input ref={inputRef} value={value} placeholder={dialog.placeholder} disabled={busy} onChange={(event) => setValue(event.target.value)} />
            </div>
            {error && <div className="form-error">{error}</div>}
            <footer>
              <button className="secondary-button" type="button" disabled={busy} onClick={onClose}>取消</button>
              <button className="primary-button" type="submit" disabled={busy || !value.trim()}>{busy ? "处理中…" : dialog.submitLabel}</button>
            </footer>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="permission-dialog" role="alertdialog" aria-modal="true" aria-label={dialog.title} onClick={(event) => event.stopPropagation()}>
        <header><div className="risk-icon outside-workspace"><Trash2 size={20} /></div><div><h2>{dialog.title}</h2><p>{dialog.message}</p></div></header>
        {error && <div className="form-error">{error}</div>}
        <footer>
          <button className="secondary-button" type="button" disabled={busy} onClick={onClose}>取消</button>
          <button className="danger-button" type="button" disabled={busy} onClick={() => void run(dialog.onConfirm)}>{busy ? "处理中…" : dialog.confirmLabel}</button>
        </footer>
      </div>
    </div>
  );
}

export function SshFilesPanel({
  terminalId,
  hostName,
  workspace,
  initialPath,
  terminalCwd,
  editorDockContainer,
  onTerminalInput,
  onError
}: {
  terminalId: string;
  hostName?: string;
  workspace?: string;
  initialPath?: string;
  terminalCwd?: SshTerminalCwdSync;
  editorDockContainer?: HTMLElement | null;
  onTerminalInput?(data: string): void;
  onError(message: string): void;
}): ReactNode {
  const [path, setPath] = useState<string>("");
  const [home, setHome] = useState<string | undefined>(undefined);
  const [entries, setEntries] = useState<SshRemoteEntry[] | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [transfers, setTransfers] = useState<TransferState[]>([]);
  const [busy, setBusy] = useState(false);
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [showHidden, setShowHidden] = useState(true);
  const [followTerminal, setFollowTerminal] = useState<boolean>(() => readFollowTerminal());
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [navState, setNavState] = useState({ canBack: false, canForward: false });
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<SshFilesDialog | null>(null);
  const [editingRemotePath, setEditingRemotePath] = useState<string | null>(null);

  // 传输 id 由渲染端生成（一次操作一个 base id，多文件在主进程拆成 base#N）。
  const transferSeqRef = useRef(0);
  // 估算传输速率的增量采样表（transferId → 上次采样点与平滑速率）。
  const speedRef = useRef(new Map<string, { at: number; bytes: number; speedBps: number }>());
  // 当前目录与 home 的 ref 镜像：传输事件与终端联动回调必须拿到**最新**值。
  const pathRef = useRef(initialPath ?? "");
  const homeRef = useRef<string | undefined>(undefined);
  const entriesRef = useRef<SshRemoteEntry[] | undefined>(undefined);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const editingPathRef = useRef(false);
  const cancelEditRef = useRef(false);
  const listSeqRef = useRef(0);
  const historyRef = useRef<{ stack: string[]; index: number }>({ stack: [], index: -1 });
  const lastTerminalSeqRef = useRef<number>(terminalCwd?.seq ?? 0);
  const listRef = useRef<HTMLDivElement | undefined>(undefined);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  // shift 连选的锚点（列表索引）。
  const anchorRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    editingPathRef.current = editingPath;
    if (editingPath) {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }
  }, [editingPath]);

  useEffect(() => {
    if (filterOpen) filterInputRef.current?.focus();
  }, [filterOpen]);

  const syncNavState = useCallback((): void => {
    const { stack, index } = historyRef.current;
    setNavState({ canBack: index > 0, canForward: index >= 0 && index < stack.length - 1 });
  }, []);

  const list = useCallback(async (target?: string, options: { historyMode?: "push" | "none"; silent?: boolean } = {}): Promise<boolean> => {
    const seq = ++listSeqRef.current;
    const historyMode = options.historyMode ?? "push";
    const preparedTarget = prepareListTarget(target, pathRef.current, homeRef.current);
    setLoading(true);
    try {
      const result = await window.piDesktop.ssh({ type: "sftp.list", terminalId, ...(preparedTarget ? { path: preparedTarget } : {}) });
      if (seq !== listSeqRef.current) return false;
      if (result.kind !== "sftp-listing") {
        if (!options.silent) onErrorRef.current("读取远端目录返回了意外结果");
        return false;
      }
      const dirChanged = result.path !== pathRef.current;
      pathRef.current = result.path;
      homeRef.current = result.home;
      entriesRef.current = result.entries;
      setPath(result.path);
      setHome(result.home);
      setEntries(result.entries);
      setSelected([]);
      anchorRef.current = undefined;
      if (dirChanged) setFilterText("");
      if (historyMode === "push") {
        const hist = historyRef.current;
        if (hist.stack[hist.index] !== result.path) {
          hist.stack = [...hist.stack.slice(0, hist.index + 1), result.path].slice(-50);
          hist.index = hist.stack.length - 1;
          syncNavState();
        }
      }
      return true;
    } catch (error) {
      if (seq !== listSeqRef.current) return false;
      if (!options.silent) onErrorRef.current(error instanceof Error ? error.message : String(error));
      // 保留已有有效目录列表：用户地址栏输错路径时不把当前目录清空成「目录为空」。
      if (entriesRef.current === undefined) {
        entriesRef.current = [];
        setEntries([]);
      }
      return false;
    } finally {
      if (seq === listSeqRef.current) setLoading(false);
    }
  }, [terminalId, syncNavState]);

  /** 刷新**当前**目录。裸调 `list()` 会回到 home（坑 ①）。 */
  const refresh = useCallback((): void => {
    void list(pathRef.current || undefined, { historyMode: "none" });
  }, [list]);

  // 从主机卡片进入（或携带终端当前目录）时载入指定目录，否则列远端主目录。
  useEffect(() => {
    void list(initialPath);
  }, [initialPath, list]);

  // 终端目录联动：开启「跟随终端」时，终端 cd / pwd / OSC 7 自动同步 SFTP 目录。
  useEffect(() => {
    if (!terminalCwd || terminalCwd.seq === lastTerminalSeqRef.current) return;
    lastTerminalSeqRef.current = terminalCwd.seq;
    if (!followTerminal || editingPathRef.current) return;
    const candidate = resolveRemotePath(terminalCwd.path, undefined, homeRef.current);
    if (!candidate) return;
    if (!terminalCwd.force && candidate === pathRef.current) return;
    void list(candidate, { silent: true });
  }, [terminalCwd, followTerminal, list]);

  // 传输进度：只认本 terminalId 的 transfer 事件。
  useEffect(() => {
    const unsubscribe = window.piDesktop.onSshData(terminalId, (event: SshEventData) => {
      if (event.type !== "transfer") return;
      let speedBps: number | undefined;
      if (event.state === "running") {
        const now = Date.now();
        const prev = speedRef.current.get(event.transferId);
        if (prev) {
          const dt = (now - prev.at) / 1000;
          const db = event.transferred - prev.bytes;
          if (dt >= 0.15 && db >= 0) {
            const instant = db / dt;
            const smoothed = prev.speedBps > 0 ? prev.speedBps * 0.6 + instant * 0.4 : instant;
            speedRef.current.set(event.transferId, { at: now, bytes: event.transferred, speedBps: smoothed });
            speedBps = smoothed;
          } else {
            speedBps = prev.speedBps > 0 ? prev.speedBps : undefined;
          }
        } else {
          speedRef.current.set(event.transferId, { at: now, bytes: event.transferred, speedBps: 0 });
        }
      } else {
        speedRef.current.delete(event.transferId);
      }
      setTransfers((current) => {
        const next = current.filter((item) => !matchesTransfer(item.transferId, event.transferId));
        return [...next, {
          transferId: event.transferId,
          direction: event.direction,
          name: event.name,
          transferred: event.transferred,
          total: event.total,
          state: event.state,
          ...(speedBps !== undefined && speedBps > 0 ? { speedBps } : {}),
          ...(event.error ? { error: event.error } : {}),
          ...(event.relativePath ? { relativePath: event.relativePath } : {})
        }].slice(-6);
      });
      // 完成/失败后刷新列表：远端可能多/少了文件。刷新的是**当前目录**，不是 home。
      if (event.state !== "running") refresh();
    });
    return unsubscribe;
  }, [terminalId, refresh]);

  const enterEntry = useCallback((entry: SshRemoteEntry): void => {
    if (entry.kind !== "directory" && entry.kind !== "link") return;
    // 符号链接可能指向目录（如 current -> releases/v2），静默尝试进入，若指向文件则留在原目录。
    void list(joinRemote(pathRef.current, entry.name), { silent: entry.kind === "link" });
  }, [list]);

  const goParent = useCallback((): void => {
    void list(parentOf(pathRef.current));
  }, [list]);

  const goHome = useCallback((): void => {
    if (!home) return;
    void list(home);
  }, [list, home]);

  const goBack = useCallback((): void => {
    const hist = historyRef.current;
    if (hist.index <= 0) return;
    hist.index -= 1;
    syncNavState();
    const target = hist.stack[hist.index];
    if (target) void list(target, { historyMode: "none" });
  }, [list, syncNavState]);

  const goForward = useCallback((): void => {
    const hist = historyRef.current;
    if (hist.index < 0 || hist.index >= hist.stack.length - 1) return;
    hist.index += 1;
    syncNavState();
    const target = hist.stack[hist.index];
    if (target) void list(target, { historyMode: "none" });
  }, [list, syncNavState]);

  const toggleFollowTerminal = useCallback((): void => {
    setFollowTerminal((current) => {
      const next = !current;
      writeFollowTerminal(next);
      return next;
    });
  }, []);

  const visibleEntries = useMemo(() => {
    if (!entries) return undefined;
    const query = filterText.trim().toLowerCase();
    const filtered = entries.filter((entry) => {
      if (!showHidden && entry.name.startsWith(".")) return false;
      if (query && !entry.name.toLowerCase().includes(query)) return false;
      return true;
    });
    const dirFactor = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((left, right) => {
      const leftDir = left.kind === "directory";
      const rightDir = right.kind === "directory";
      if (leftDir !== rightDir) return leftDir ? -1 : 1;
      if (sortKey === "size") return (left.size - right.size) * dirFactor || left.name.localeCompare(right.name);
      if (sortKey === "mtime") return (left.mtimeMs - right.mtimeMs) * dirFactor || left.name.localeCompare(right.name);
      return left.name.localeCompare(right.name) * dirFactor;
    });
  }, [entries, showHidden, filterText, sortKey, sortDir]);

  const toggleSort = useCallback((key: SortKey): void => {
    setSortKey((current) => {
      if (current === key) {
        setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
        return current;
      }
      setSortDir(key === "name" ? "asc" : "desc");
      return key;
    });
  }, []);

  const selectRow = useCallback((entry: SshRemoteEntry, index: number, modifiers: { shift: boolean; toggle: boolean }): void => {
    setSelected((current) => {
      const all = visibleEntries ?? [];
      if (modifiers.shift && anchorRef.current !== undefined) {
        const from = Math.min(anchorRef.current, index);
        const to = Math.max(anchorRef.current, index);
        return all.slice(from, to + 1).map((item) => item.name);
      }
      anchorRef.current = index;
      if (modifiers.toggle) {
        return current.includes(entry.name) ? current.filter((name) => name !== entry.name) : [...current, entry.name];
      }
      return [entry.name];
    });
  }, [visibleEntries]);

  const scrollRowIntoView = useCallback((name: string): void => {
    // 不走 querySelector + CSS.escape（happy-dom 没有 CSS.escape），逐行比对 dataset 名。
    const rows = listRef.current?.querySelectorAll<HTMLElement>(".ssh-files-row") ?? [];
    for (const row of Array.from(rows)) {
      if (row.dataset.name === name) {
        row.scrollIntoView?.({ block: "nearest" });
        return;
      }
    }
  }, []);

  const uploadLocalPaths = useCallback(async (files: string[], targetDir?: string): Promise<void> => {
    if (files.length === 0) return;
    const remoteDir = targetDir || pathRef.current;
    if (!remoteDir) return;
    setBusy(true);
    try {
      const base = `ui-upload-${++transferSeqRef.current}`;
      // 先用文件名占位显示（主进程的 running 事件随后覆盖）。
      setTransfers((current) => [...current, ...files.map((file, index) => ({
        transferId: files.length > 1 ? `${base}#${index + 1}` : base,
        direction: "upload" as const,
        name: baseName(file),
        transferred: 0,
        total: 0,
        state: "running" as const
      }))].slice(-6));
      await window.piDesktop.ssh({ type: "sftp.upload", terminalId, transferId: base, remoteDir, localPaths: files });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [terminalId, onError]);

  const upload = useCallback(async (targetDir?: string): Promise<void> => {
    setBusy(true);
    try {
      const files = await window.piDesktop.chooseSshUploadFiles(workspace);
      if (files.length === 0) return;
      await uploadLocalPaths(files, targetDir);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [workspace, uploadLocalPaths, onError]);

  const downloadEntries = useCallback(async (chosen: SshRemoteEntry[]): Promise<void> => {
    const files = chosen.filter((entry) => entry.kind !== "directory");
    if (files.length === 0) return;
    if (!workspace) {
      onError("下载需要一个工作区来确定落盘目录。请先在侧边栏选择或新建一个工作区再试。");
      return;
    }
    setBusy(true);
    try {
      const base = `ui-download-${++transferSeqRef.current}`;
      setTransfers((current) => [...current, ...files.map((entry, index) => ({
        transferId: files.length > 1 ? `${base}#${index + 1}` : base,
        direction: "download" as const,
        name: entry.name,
        transferred: 0,
        total: 0,
        state: "running" as const
      }))].slice(-6));
      await window.piDesktop.ssh({
        type: "sftp.download",
        terminalId,
        transferId: base,
        remotePaths: files.map((entry) => joinRemote(pathRef.current, entry.name)),
        // 传工作区而非目标目录：落盘位置（.pidesktop/downloads/）由主进程按统一下载策略推导。
        workspace
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [terminalId, workspace, onError]);

  const download = useCallback(async (): Promise<void> => {
    const chosen = (entries ?? []).filter((entry) => selected.includes(entry.name) && entry.kind !== "directory");
    await downloadEntries(chosen);
  }, [entries, selected, downloadEntries]);

  const copyText = useCallback((text: string): void => {
    navigator.clipboard?.writeText(text).catch((error: unknown) => {
      onError(error instanceof Error ? error.message : "复制失败");
    });
  }, [onError]);

  const sendCdToTerminal = useCallback((targetPath: string): void => {
    if (!onTerminalInput || !targetPath) return;
    onTerminalInput(`cd ${quotePosixShellArg(targetPath)}\r`);
  }, [onTerminalInput]);

  const promptCreateDir = useCallback((parentDir?: string): void => {
    const baseDir = parentDir || pathRef.current;
    if (!baseDir) return;
    setDialog({
      kind: "prompt",
      title: "新建文件夹",
      label: `在 ${baseDir} 中新建文件夹`,
      placeholder: "输入文件夹名称",
      initial: "",
      submitLabel: "创建",
      onSubmit: async (name) => {
        const clean = name.replace(/^\/+|\/+$/gu, "");
        if (!clean || clean.includes("/")) throw new Error("名称不能包含斜杠 `/`");
        await window.piDesktop.ssh({ type: "sftp.mkdir", terminalId, path: joinRemote(baseDir, clean) });
        refresh();
      }
    });
  }, [terminalId, refresh]);

  const promptCreateFile = useCallback((parentDir?: string): void => {
    const baseDir = parentDir || pathRef.current;
    if (!baseDir) return;
    setDialog({
      kind: "prompt",
      title: "新建空白文件",
      label: `在 ${baseDir} 中新建文件`,
      placeholder: "例如 .env 或 config.yaml",
      initial: "",
      submitLabel: "创建",
      onSubmit: async (name) => {
        const clean = name.replace(/^\/+|\/+$/gu, "");
        if (!clean || clean.includes("/")) throw new Error("名称不能包含斜杠 `/`");
        await window.piDesktop.ssh({ type: "sftp.create-file", terminalId, path: joinRemote(baseDir, clean) });
        refresh();
      }
    });
  }, [terminalId, refresh]);

  const promptRename = useCallback((entry: SshRemoteEntry): void => {
    const dir = pathRef.current;
    if (!dir) return;
    setDialog({
      kind: "prompt",
      title: "重命名",
      label: "新名称",
      placeholder: entry.name,
      initial: entry.name,
      submitLabel: "重命名",
      onSubmit: async (nextName) => {
        const clean = nextName.trim();
        if (!clean || clean.includes("/")) throw new Error("名称不能为空或包含 `/`");
        if (clean === entry.name) return;
        await window.piDesktop.ssh({
          type: "sftp.rename",
          terminalId,
          from: joinRemote(dir, entry.name),
          to: joinRemote(dir, clean)
        });
        refresh();
      }
    });
  }, [terminalId, refresh]);

  const confirmDelete = useCallback((targets: SshRemoteEntry[]): void => {
    const dir = pathRef.current;
    if (!dir || targets.length === 0) return;
    const hasDir = targets.some((entry) => entry.kind === "directory");
    const title = targets.length === 1 ? `删除「${targets[0]!.name}」` : `删除 ${targets.length} 个远端项目`;
    const message = targets.length === 1
      ? hasDir
        ? `将永久删除远端文件夹 ${joinRemote(dir, targets[0]!.name)} 及其全部内容，无法恢复。`
        : `将永久删除远端文件 ${joinRemote(dir, targets[0]!.name)}，无法恢复。`
      : `将永久删除选中的 ${targets.length} 个远端项目${hasDir ? "（含文件夹及其全部内容）" : ""}，无法恢复。`;
    setDialog({
      kind: "confirm",
      title,
      message,
      confirmLabel: "确认删除",
      onConfirm: async () => {
        await window.piDesktop.ssh({
          type: "sftp.delete",
          terminalId,
          paths: targets.map((entry) => joinRemote(dir, entry.name))
        });
        refresh();
      }
    });
  }, [terminalId, refresh]);

  const beginEditPath = useCallback((): void => {
    if (!pathRef.current) return;
    cancelEditRef.current = false;
    setPathDraft(pathRef.current);
    setEditingPath(true);
  }, []);

  const commitPathDraft = useCallback((): void => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingPath(false);
      return;
    }
    const next = pathDraft.trim();
    setEditingPath(false);
    if (!next) return;
    const resolved = prepareListTarget(next, pathRef.current, homeRef.current);
    if (resolved && resolved !== pathRef.current) void list(resolved);
  }, [pathDraft, list]);

  const openRowMenu = useCallback((entry: SshRemoteEntry, index: number, event: ReactMouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    const all = entriesRef.current ?? [];
    const effectiveNames = selected.includes(entry.name) ? selected : [entry.name];
    if (!selected.includes(entry.name)) {
      anchorRef.current = index;
      setSelected([entry.name]);
    }
    const selectedEntries = all.filter((item) => effectiveNames.includes(item.name));
    const single = selectedEntries.length === 1 ? entry : undefined;
    const fullPath = joinRemote(pathRef.current, entry.name);
    const downloadableFiles = selectedEntries.filter((item) => item.kind !== "directory");
    const items: ContextMenuItem[] = [];

    if (single && single.kind !== "directory") {
      items.push({
        label: "编辑",
        icon: <FilePenLine size={14} />,
        hint: "F4",
        disabled: busy,
        onClick: () => setEditingRemotePath(fullPath)
      });
      if (single.kind !== "link") items.push({ divider: true });
    }

    if (single && (single.kind === "directory" || single.kind === "link")) {
      items.push({
        label: single.kind === "directory" ? "打开目录" : "尝试作为目录打开",
        icon: <FolderOpen size={14} />,
        onClick: () => enterEntry(single)
      });
      if (onTerminalInput) {
        items.push({
          label: "在终端中进入此目录",
          icon: <Terminal size={14} />,
          onClick: () => sendCdToTerminal(fullPath)
        });
      }
      if (single.kind === "directory") {
        items.push({
          label: "上传文件到此目录…",
          icon: <Upload size={14} />,
          disabled: busy,
          onClick: () => void upload(fullPath)
        });
      }
      items.push({ divider: true });
    }

    if (downloadableFiles.length > 0) {
      items.push({
        label: downloadableFiles.length > 1 ? `下载选中文件 (${downloadableFiles.length})` : "下载到工作区",
        icon: <Download size={14} />,
        disabled: busy || !workspace,
        onClick: () => void downloadEntries(downloadableFiles)
      });
      items.push({ divider: true });
    }

    if (single && single.kind !== "directory" && onTerminalInput) {
      items.push({
        label: "发送路径到终端",
        icon: <Terminal size={14} />,
        onClick: () => onTerminalInput(`${quotePosixShellArg(fullPath)} `)
      });
    }

    items.push({
      label: selectedEntries.length > 1 ? "复制选中路径" : "复制远端路径",
      icon: <Copy size={14} />,
      onClick: () => copyText(selectedEntries.map((item) => joinRemote(pathRef.current, item.name)).join("\n"))
    });
    items.push({
      label: selectedEntries.length > 1 ? "复制选中名称" : "复制名称",
      icon: <Copy size={14} />,
      onClick: () => copyText(selectedEntries.map((item) => item.name).join("\n"))
    });

    items.push({ divider: true });
    if (single) {
      items.push({
        label: "重命名",
        icon: <Pencil size={14} />,
        hint: "F2",
        disabled: busy,
        onClick: () => promptRename(single)
      });
    }
    items.push({
      label: selectedEntries.length > 1 ? `删除选中 (${selectedEntries.length})` : "删除",
      icon: <Trash2 size={14} />,
      hint: "Del",
      danger: true,
      disabled: busy,
      onClick: () => confirmDelete(selectedEntries)
    });

    items.push({ divider: true });
    items.push({
      label: "新建文件夹",
      icon: <FolderPlus size={14} />,
      disabled: busy || !pathRef.current,
      onClick: () => promptCreateDir()
    });
    items.push({
      label: "新建空白文件",
      icon: <FilePlus size={14} />,
      disabled: busy || !pathRef.current,
      onClick: () => promptCreateFile()
    });
    items.push({
      label: "刷新",
      icon: <RefreshCw size={14} />,
      hint: "F5",
      onClick: refresh
    });

    setMenu({ x: event.clientX, y: event.clientY, items });
  }, [
    selected,
    busy,
    workspace,
    onTerminalInput,
    enterEntry,
    sendCdToTerminal,
    upload,
    downloadEntries,
    copyText,
    promptRename,
    confirmDelete,
    promptCreateDir,
    promptCreateFile,
    refresh
  ]);

  const openBackgroundMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const currentPath = pathRef.current;
    const items: ContextMenuItem[] = [
      { label: "刷新", icon: <RefreshCw size={14} />, hint: "F5", onClick: refresh },
      { label: "上传文件到此目录…", icon: <Upload size={14} />, disabled: busy || !currentPath, onClick: () => void upload() },
      { label: "新建文件夹", icon: <FolderPlus size={14} />, disabled: busy || !currentPath, onClick: () => promptCreateDir() },
      { label: "新建空白文件", icon: <FilePlus size={14} />, disabled: busy || !currentPath, onClick: () => promptCreateFile() },
      { divider: true },
      ...(onTerminalInput && currentPath ? [{
        label: "在终端中进入当前目录",
        icon: <Terminal size={14} />,
        onClick: () => sendCdToTerminal(currentPath)
      }] : []),
      ...(currentPath ? [{
        label: "复制当前路径",
        icon: <Copy size={14} />,
        onClick: () => copyText(currentPath)
      }] : []),
      { divider: true },
      {
        label: showHidden ? "隐藏点文件" : "显示隐藏文件",
        icon: showHidden ? <EyeOff size={14} /> : <Eye size={14} />,
        onClick: () => setShowHidden((value) => !value)
      }
    ];
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, [busy, onTerminalInput, showHidden, refresh, upload, promptCreateDir, promptCreateFile, sendCdToTerminal, copyText]);

  const openPathMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    const currentPath = pathRef.current;
    const items: ContextMenuItem[] = [
      { label: "编辑路径", icon: <Pencil size={14} />, hint: "Ctrl+L", disabled: !currentPath, onClick: beginEditPath },
      ...(currentPath ? [{ label: "复制当前路径", icon: <Copy size={14} />, onClick: () => copyText(currentPath) }] : []),
      ...(onTerminalInput && currentPath ? [{ label: "在终端中进入当前目录", icon: <Terminal size={14} />, onClick: () => sendCdToTerminal(currentPath) }] : [])
    ];
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, [beginEditPath, copyText, onTerminalInput, sendCdToTerminal]);

  const onPanelKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      beginEditPath();
      return;
    }
    if (event.altKey && event.key.toLowerCase() === "d") {
      event.preventDefault();
      beginEditPath();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setFilterOpen(true);
      window.setTimeout(() => filterInputRef.current?.focus(), 0);
      return;
    }
    if (event.key === "F5") {
      event.preventDefault();
      refresh();
      return;
    }
    if (event.altKey && event.key === "ArrowLeft") {
      event.preventDefault();
      goBack();
      return;
    }
    if (event.altKey && event.key === "ArrowRight") {
      event.preventDefault();
      goForward();
    }
  }, [beginEditPath, refresh, goBack, goForward]);

  const onListKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const all = visibleEntries ?? [];
    if (event.key === "Backspace") {
      event.preventDefault();
      goParent();
      return;
    }
    if (all.length === 0) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelected(all.map((entry) => entry.name));
      return;
    }
    if (event.key === "F2" && selected.length === 1 && !busy) {
      const target = all.find((entry) => entry.name === selected[0]);
      if (target) {
        event.preventDefault();
        promptRename(target);
      }
      return;
    }
    if (event.key === "F4" && selected.length === 1 && !busy) {
      const target = all.find((entry) => entry.name === selected[0]);
      if (target && target.kind !== "directory") {
        event.preventDefault();
        setEditingRemotePath(joinRemote(pathRef.current, target.name));
      }
      return;
    }
    if (event.key === "Delete" && selected.length > 0 && !busy) {
      const targets = all.filter((entry) => selected.includes(entry.name));
      if (targets.length > 0) {
        event.preventDefault();
        confirmDelete(targets);
      }
      return;
    }
    if (event.key === "Enter") {
      const active = all.find((entry) => selected.includes(entry.name));
      if (active && (active.kind === "directory" || active.kind === "link")) {
        event.preventDefault();
        enterEntry(active);
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const currentIndex = all.findIndex((entry) => selected.includes(entry.name));
    const nextIndex = currentIndex < 0
      ? 0
      : Math.min(all.length - 1, Math.max(0, currentIndex + (event.key === "ArrowDown" ? 1 : -1)));
    anchorRef.current = nextIndex;
    const next = all[nextIndex];
    if (!next) return;
    setSelected([next.name]);
    scrollRowIntoView(next.name);
  }, [visibleEntries, goParent, enterEntry, scrollRowIntoView, selected, busy, promptRename, confirmDelete]);

  const onDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>): void => {
    if (!pathRef.current || busy) return;
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
      setDragOver(true);
    }
  }, [busy]);

  const onDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
  }, []);

  const onDrop = useCallback((event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragOver(false);
    if (!pathRef.current || busy) return;
    // 拖入文件的本地路径必须走 preload 的 `webUtils.getPathForFile`（Electron 32+ 已移除 File.path）。
    const dropped: string[] = [];
    for (const file of Array.from(event.dataTransfer?.files ?? [])) {
      let filePath = "";
      try {
        filePath = window.piDesktop.getPathForFile?.(file)?.trim() ?? "";
      } catch {
        filePath = "";
      }
      if (filePath) dropped.push(filePath);
    }
    if (dropped.length === 0) {
      onError("未能读取拖入文件的本地路径，请改用上方「上传」按钮选择文件");
      return;
    }
    void uploadLocalPaths(dropped);
  }, [busy, uploadLocalPaths, onError]);

  const cancel = useCallback((transferId: string): void => {
    void window.piDesktop.ssh({ type: "sftp.cancel", terminalId, transferId }).catch((error: unknown) => {
      onError(error instanceof Error ? error.message : String(error));
    });
  }, [terminalId, onError]);

  const dismissTransfer = useCallback((transferId: string): void => {
    setTransfers((current) => current.filter((item) => item.transferId !== transferId));
  }, []);

  const openInExplorer = useCallback((relativePath: string): void => {
    if (!workspace) return;
    void window.piDesktop.revealInExplorer(workspace, relativePath).catch((error: unknown) => {
      onError(error instanceof Error ? error.message : String(error));
    });
  }, [workspace, onError]);

  const crumb = useMemo(() => buildBreadcrumb(path, home), [path, home]);
  const downloadable = selected.filter((name) => (entries ?? []).some((entry) => entry.name === name && entry.kind !== "directory")).length;
  // 正在跑的排前面（用户最关心），已结束的最多留 3 条，避免把列表挤没。
  const orderedTransfers = [...transfers.filter((item) => item.state === "running"), ...transfers.filter((item) => item.state !== "running").slice(-3)];
  const atRoot = path === "/";

  return (
    <div
      className={`ssh-files${dragOver ? " drag-over" : ""}`}
      data-pane="ssh-files"
      onKeyDown={onPanelKeyDown}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="ssh-files-toolbar">
        <div className="ssh-files-nav">
          <button type="button" className="ssh-files-navbtn" title="后退（Alt+←）" aria-label="后退" onClick={goBack} disabled={!navState.canBack || loading}><ArrowLeft size={14} /></button>
          <button type="button" className="ssh-files-navbtn" title="前进（Alt+→）" aria-label="前进" onClick={goForward} disabled={!navState.canForward || loading}><ArrowRight size={14} /></button>
          <button type="button" className="ssh-files-navbtn" title="上一级（Backspace）" aria-label="上一级" onClick={goParent} disabled={atRoot || loading}><ArrowUp size={14} /></button>
          <button type="button" className="ssh-files-navbtn" title={home ? `主目录 ${home}` : "主目录"} aria-label="主目录" onClick={goHome} disabled={!home || path === home || loading}><Home size={14} /></button>
        </div>
        {editingPath ? (
          <form
            className="ssh-files-path editing"
            onSubmit={(event) => {
              event.preventDefault();
              commitPathDraft();
            }}
          >
            <input
              ref={pathInputRef}
              className="ssh-files-path-input"
              aria-label="输入远端目录路径"
              placeholder="输入绝对路径、~/… 或相对路径，回车跳转"
              value={pathDraft}
              autoFocus
              onChange={(event) => setPathDraft(event.target.value)}
              onBlur={commitPathDraft}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelEditRef.current = true;
                  setEditingPath(false);
                }
              }}
            />
          </form>
        ) : (
          <div
            className="ssh-files-path"
            title={path ? `${path}（点击空白处或右侧编辑按钮输入路径，Ctrl+L）` : "…"}
            onClick={(event) => {
              if (event.target === event.currentTarget) beginEditPath();
            }}
            onDoubleClick={beginEditPath}
            onContextMenu={openPathMenu}
          >
            <div
              className="ssh-files-crumbs"
              onClick={(event) => {
                if (event.target === event.currentTarget) beginEditPath();
              }}
            >
              {crumb.map((segment, index) => (
                <Fragment key={`${segment.target}-${index}`}>
                  {index > 0 && <span className="ssh-files-sep">/</span>}
                  <button
                    type="button"
                    className="ssh-files-crumb"
                    onClick={(event) => {
                      event.stopPropagation();
                      void list(segment.target);
                    }}
                  >
                    {segment.label}
                  </button>
                </Fragment>
              ))}
            </div>
            <button
              type="button"
              className="ssh-files-path-edit"
              title="输入目录路径（Ctrl+L）"
              aria-label="编辑路径"
              disabled={!path}
              onClick={(event) => {
                event.stopPropagation();
                beginEditPath();
              }}
            >
              <Pencil size={11} />
            </button>
          </div>
        )}
        <div className="ssh-files-toolbar-actions">
          <button
            type="button"
            className={`ssh-files-navbtn${followTerminal ? " active" : ""}`}
            title={followTerminal ? "跟随终端目录已开启（终端 cd / pwd 自动同步，点击暂停）" : "跟随终端目录已暂停（点击开启）"}
            aria-label={followTerminal ? "关闭跟随终端目录" : "开启跟随终端目录"}
            aria-pressed={followTerminal}
            onClick={toggleFollowTerminal}
          >
            <Link2 size={14} />
          </button>
          <button
            type="button"
            className={`ssh-files-navbtn${filterOpen || filterText ? " active" : ""}`}
            title="过滤当前目录文件（Ctrl+F）"
            aria-label="过滤文件"
            aria-pressed={filterOpen}
            onClick={() => {
              setFilterOpen((open) => {
                if (open) setFilterText("");
                return !open;
              });
            }}
          >
            <Search size={14} />
          </button>
          <button
            type="button"
            className="ssh-files-navbtn"
            title={showHidden ? "隐藏以 . 开头的文件" : "显示隐藏文件"}
            aria-label={showHidden ? "隐藏点文件" : "显示点文件"}
            aria-pressed={showHidden}
            onClick={() => setShowHidden((value) => !value)}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button type="button" className="ssh-files-navbtn" title="刷新当前目录（F5）" aria-label="刷新当前目录" onClick={refresh} disabled={loading}><RefreshCw className={loading ? "spinning" : undefined} size={14} /></button>
          <span className="ssh-files-toolbar-divider" aria-hidden="true" />
          <button type="button" className="ssh-files-action primary ssh-files-upload" data-control="ssh-upload" onClick={() => void upload()} disabled={busy || !path} title={path ? `上传到这个目录：${path}` : "正在读取远端目录…"}>
            {busy ? <LoaderCircle className="spinning" size={13} /> : <Upload size={13} />}上传
          </button>
          <button
            type="button"
            className="ssh-files-action ssh-files-download"
            data-control="ssh-download"
            onClick={() => void download()}
            disabled={busy || downloadable === 0}
            title={!workspace ? "下载需要一个工作区来确定落盘目录" : downloadable === 0 ? "先在列表里选中文件" : "下载选中文件到工作区 .pidesktop/downloads/"}
          >
            <Download size={13} />下载{downloadable > 1 ? ` ${downloadable}` : ""}
          </button>
        </div>
      </div>

      {filterOpen && (
        <div className="ssh-files-filter">
          <Search size={12} className="ssh-files-filter-icon" aria-hidden="true" />
          <input
            ref={filterInputRef}
            className="ssh-files-filter-input"
            aria-label="按名称过滤远端文件"
            placeholder="过滤当前目录文件名…"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setFilterText("");
                setFilterOpen(false);
              }
            }}
          />
          {filterText && (
            <button type="button" className="ssh-files-navbtn ssh-files-filter-clear" aria-label="清空过滤" onClick={() => setFilterText("")}><X size={12} /></button>
          )}
        </div>
      )}

      {dragOver && path && (
        <div className="ssh-files-drop-hint" aria-live="polite">
          <Upload size={13} />
          <span>松开鼠标上传到 {path}</span>
        </div>
      )}

      <div className="ssh-files-columns">
        <span />
        <button type="button" className="ssh-files-col-btn" onClick={() => toggleSort("name")}>
          名称{sortKey === "name" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
        </button>
        <button type="button" className="ssh-files-col-btn num" onClick={() => toggleSort("size")}>
          大小{sortKey === "size" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
        </button>
        <button type="button" className="ssh-files-col-btn num" onClick={() => toggleSort("mtime")}>
          修改时间{sortKey === "mtime" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
        </button>
      </div>

      <div
        className="ssh-files-list"
        role="listbox"
        aria-label="远端文件"
        aria-multiselectable="true"
        aria-busy={loading}
        tabIndex={0}
        ref={(element) => { listRef.current = element ?? undefined; }}
        onKeyDown={onListKeyDown}
        onContextMenu={openBackgroundMenu}
      >
        {loading && visibleEntries === undefined && <div className="ssh-files-empty"><LoaderCircle className="spinning" size={16} /><span>读取目录中…</span></div>}
        {visibleEntries?.length === 0 && !loading && (
          <div className="ssh-files-empty">
            <FolderOpen size={20} />
            <span>
              {filterText.trim()
                ? `没有匹配「${filterText.trim()}」的文件`
                : entries && entries.length > 0
                  ? "当前目录下全是隐藏文件"
                  : "目录为空"}
            </span>
            <span className="ssh-files-empty-hint">可右键新建/管理，或拖入本地文件上传</span>
          </div>
        )}
        {visibleEntries?.map((entry, index) => {
          const isSelected = selected.includes(entry.name);
          const tooltip = [entry.name, entry.permissions, entry.kind !== "directory" ? entry.sizeText : undefined, entry.mtimeText].filter(Boolean).join(" · ");
          return (
            <button
              type="button"
              key={entry.name}
              role="option"
              aria-selected={isSelected}
              data-name={entry.name}
              data-kind={entry.kind}
              className={`ssh-files-row${isSelected ? " selected" : ""}`}
              title={tooltip}
              onClick={(event) => selectRow(entry, index, { shift: event.shiftKey, toggle: event.ctrlKey || event.metaKey })}
              onDoubleClick={() => enterEntry(entry)}
              onContextMenu={(event) => openRowMenu(entry, index, event)}
            >
              <span className="ssh-files-icon">{entry.kind === "directory" ? <Folder size={14} /> : <FileIcon size={14} />}</span>
              <span className="ssh-files-name">{entry.name}</span>
              <span className="ssh-files-size">{entry.sizeText}</span>
              <span className="ssh-files-time">{entry.mtimeText}</span>
            </button>
          );
        })}
      </div>

      {orderedTransfers.length > 0 && (
        <div className="ssh-files-transfers">
          {orderedTransfers.map((item) => (
            <TransferRow key={item.transferId} transfer={item} onCancel={cancel} onDismiss={dismissTransfer} onReveal={openInExplorer} />
          ))}
        </div>
      )}

      {/* 必须 portal 到 document.body：外层 .content-preview-panel 带 transform 与 overflow:hidden，
          不 portal 时 position:fixed 会以预览面板而非视口为包含块，导致菜单偏移到面板外被裁切。 */}
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />, document.body)}
      {dialog && createPortal(<SshFilesDialogView dialog={dialog} onClose={() => setDialog(null)} />, document.body)}
      {editingRemotePath && (
        <SshFileEditorModal
          terminalId={terminalId}
          hostName={hostName}
          remotePath={editingRemotePath}
          dockContainer={editorDockContainer}
          onSaved={refresh}
          onClose={() => setEditingRemotePath(null)}
        />
      )}
    </div>
  );
}

function TransferRow({
  transfer,
  onCancel,
  onDismiss,
  onReveal
}: {
  transfer: TransferState;
  onCancel(transferId: string): void;
  onDismiss(transferId: string): void;
  onReveal(relativePath: string): void;
}): ReactNode {
  const percent = transfer.total > 0 ? Math.min(100, Math.round((transfer.transferred / transfer.total) * 100)) : 0;
  const label = transfer.direction === "upload" ? "上传" : "下载";
  const speedText = transfer.state === "running" && transfer.speedBps && transfer.speedBps > 0 ? ` · ${formatBytes(Math.round(transfer.speedBps))}/s` : "";
  const etaText = transfer.state === "running" && transfer.speedBps && transfer.speedBps > 0 && transfer.total > transfer.transferred
    ? ` · 剩余 ${formatDuration((transfer.total - transfer.transferred) / transfer.speedBps)}`
    : "";
  const meta = transfer.state === "running"
    ? `${transfer.total > 0 ? `${percent}% · ` : ""}${formatBytes(transfer.transferred)}${transfer.total > 0 ? ` / ${formatBytes(transfer.total)}` : ""}${speedText}${etaText}`
    : transfer.state === "done"
      ? formatBytes(transfer.transferred)
      : transfer.state === "cancelled"
        ? "已取消"
        : "失败";
  return (
    <div className={`ssh-transfer ${transfer.state}`}>
      <span className="ssh-transfer-icon">
        {transfer.state === "running" ? <LoaderCircle className="spinning" size={12} />
          : transfer.state === "done" ? <Check size={12} />
            : transfer.state === "cancelled" ? <X size={12} />
              : <AlertCircle size={12} />}
      </span>
      <span className="ssh-transfer-name" title={transfer.name}>{label}：{transfer.name}</span>
      <span className="ssh-transfer-meta">{meta}</span>
      {transfer.state === "running" && (
        <button type="button" className="ssh-files-navbtn ssh-transfer-cancel" data-control="ssh-transfer-cancel" title="取消传输" aria-label="取消传输" onClick={() => onCancel(transfer.transferId)}><X size={12} /></button>
      )}
      {transfer.state === "done" && transfer.relativePath && (
        <button type="button" className="ssh-transfer-reveal" onClick={() => onReveal(transfer.relativePath!)}>在文件夹中打开</button>
      )}
      {transfer.state === "error" && transfer.error && <span className="ssh-transfer-error" title={transfer.error}>{transfer.error}</span>}
      {transfer.state !== "running" && (
        <button type="button" className="ssh-files-navbtn ssh-transfer-dismiss" title="关闭这条记录" aria-label="关闭传输记录" onClick={() => onDismiss(transfer.transferId)}><X size={11} /></button>
      )}
      {transfer.state === "running" && (
        <span className={`ssh-transfer-progress${transfer.total > 0 ? "" : " indeterminate"}`} style={transfer.total > 0 ? { width: `${percent}%` } : undefined} />
      )}
    </div>
  );
}

// ——— 纯助手（渲染端本地，与主进程的 remoteJoin/remoteParent 语义一致）———

function prepareListTarget(target: string | undefined, currentPath: string, home: string | undefined): string | undefined {
  const trimmed = target?.trim();
  if (!trimmed) return undefined;
  // 若用户/终端传 `~` 或 `~/...` 且 home 尚未获知，直接透传给后端展开。
  if ((trimmed === "~" || trimmed.startsWith("~/")) && !home) return trimmed;
  return resolveRemotePath(trimmed, currentPath || undefined, home);
}

/** 多文件传输时主进程用 `base#N` 子 id，事件回来要能对上占位项。 */
function matchesTransfer(placeholderId: string, eventId: string): boolean {
  return placeholderId === eventId || eventId.startsWith(`${placeholderId}#`) || placeholderId.startsWith(`${eventId}#`);
}

function joinRemote(dir: string, name: string): string {
  const base = dir.replace(/\/+$/u, "");
  return base ? `${base}/${name}` : `/${name}`;
}

function parentOf(dir: string): string {
  const trimmed = dir.replace(/\/+$/u, "");
  if (!trimmed || trimmed === "/") return "/";
  const index = trimmed.lastIndexOf("/");
  return index <= 0 ? "/" : trimmed.slice(0, index);
}

function baseName(path: string): string {
  return path.split(/[/\\]/u).pop() || path;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[index]}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) return "<1s";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded}s`;
  const minutes = Math.floor(rounded / 60);
  const remSeconds = rounded % 60;
  if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/** 面包屑：当前目录在 home 之内时把 home 前缀折成「~」（不再重复画根 `/`），其余按段拆分。
 * home 判定必须按**路径边界**比较：`/home/pix` 不属于 `/home/pi`。 */
function buildBreadcrumb(path: string, home: string | undefined): Array<{ label: string; target: string }> {
  if (!path || path === "/") return [{ label: "/", target: "/" }];
  const homePrefix = home && home !== "/" ? home.replace(/\/+$/u, "") : undefined;
  const underHome = homePrefix !== undefined && (path === homePrefix || path.startsWith(`${homePrefix}/`));
  const segments: Array<{ label: string; target: string }> = underHome ? [] : [{ label: "/", target: "/" }];
  if (homePrefix && underHome) segments.push({ label: "~", target: homePrefix });
  const rest = (underHome && homePrefix ? path.slice(homePrefix.length) : path).replace(/^\/+/u, "");
  let acc = underHome && homePrefix ? homePrefix : "";
  for (const part of rest.split("/").filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : `/${part}`;
    segments.push({ label: part, target: acc });
  }
  return segments;
}
