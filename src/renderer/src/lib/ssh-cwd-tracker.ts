import { PROMPT_LINE_RE, splitPromptHead } from "./terminal-prompt";

/**
 * SSH 终端工作目录（CWD）追踪器 —— 驱动终端与 SFTP 面板的自动目录联动。
 *
 * 信号源（全部从终端既有输出流被动解析，**绝不**向远端 shell 注入额外命令）：
 * 1. OSC 7 / OSC 9;9：现代 shell（zsh/fish/vte bash/starship）主动上报的绝对路径；
 * 2. `pwd` 输出：用户输入 `pwd`（含 `pwd -P`/`pwd -L`/`cd ... && pwd`）后的下一行绝对路径，
 *    带 `force: true`——即使用户刚才在 SFTP 里手动切去了别的目录，在终端敲 `pwd` 也能立刻拉回；
 * 3. 提示符路径：含绝对路径或 `~` 的提示符（`user@host:/var/log$`、`root@vm:~/app#`、
 *    `[root@vm /etc]#`）；仅显示目录基名的提示符（如 CentOS 默认 `[root@vm nginx]#`）忽略；
 * 4. 简单 `cd <path>`：面向仅显示基名的提示符，若 `cd` 后紧跟新提示符且无报错输出，
 *    按已知当前目录解析目标路径。
 *
 * 纯函数 + 有状态工厂，零 DOM/xterm 依赖，方便针对各种 shell 形态做单测。
 */

export interface SshCwdUpdate {
  /** 解析出的远端目录（绝对路径或 `~` / `~/...`）。 */
  path: string;
  source: "osc" | "pwd" | "prompt" | "cd";
  /** 为 true 时即使路径与上次终端上报一致也强制同步 SFTP（显式 `pwd` 场景）。 */
  force: boolean;
}

export interface SshCwdTracker {
  /** 喂入一块原始 SSH 终端输出，若检测到新的目录切换或显式 `pwd` 则返回最新更新。 */
  feed(chunk: string): SshCwdUpdate | undefined;
  /** 最近一次确认的终端目录。 */
  current(): string | undefined;
  /** 重连或清状态时复位。 */
  reset(): void;
}

/** 通用单行提示符检测（含常见非 `@` 提示符如 `bash-5.1# `、`❯ `、`➜  dir `），用于判定 cd 是否无报错返回。 */
const GENERIC_PROMPT_RE = /^(?:\([^()\s]{1,24}\)[ \t]+)?(?:(?:\[[^[\]\n]{1,80}\]|[^\s#$%>\n]{1,120})[ \t]?[$#%>]|[❯➜λ»])(?:[ \t]|$)/u;

/** 匹配 OSC 7（file://host/path）与 OSC 9;9（/path）序列。 */
const OSC_CWD_RE = /\x1b\](?:7;file:\/\/[^/\x07\x1b]*(\/[^\x07\x1b]*)|9;9;(\/[^\x07\x1b]*))(?:\x07|\x1b\\)/gu;

/** 匹配一般 ANSI 控制序列（CSI / OSC / DCS / 字符集切换 / 单字节 ESC），保留 \x1b[K 单独处理行内清除。 */
const ANSI_NON_EL_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<=>!]*[A-JL-Za-z@`~]|\x1b\[[1-9][0-9;]*K|\x1b[()][0-9A-Za-z]|\x1b[=>78NODMHc]/gu;
const ANSI_EL_TO_END = /\x1b\[0?K/gu;

/** POSIX 路径规整（渲染端本地与 SFTP 后端同口径）。 */
export function resolveRemotePath(raw: string, base?: string, home?: string): string {
  const trimmed = raw.trim().replace(/\\/gu, "/");
  const cleanHome = home?.trim() ? home.trim().replace(/\/+$/u, "") || "/" : undefined;
  if (!trimmed) return cleanHome ?? "/";
  if (trimmed === "~") return cleanHome ?? "~";
  if (trimmed.startsWith("~/")) {
    if (!cleanHome) {
      const rest = normalizeSegments(trimmed.slice(2));
      return rest ? `~/${rest}` : "~";
    }
    const prefix = cleanHome === "/" ? "" : cleanHome;
    const combined = `${prefix}${trimmed.slice(1)}`;
    const norm = normalizeSegments(combined);
    return norm ? `/${norm}` : "/";
  }
  if (trimmed.startsWith("/")) {
    const norm = normalizeSegments(trimmed);
    return norm ? `/${norm}` : "/";
  }
  const cleanBase = base?.trim();
  if (!cleanBase) return trimmed;
  if (cleanBase === "~" || cleanBase.startsWith("~/")) {
    if (cleanHome) {
      const absBase = resolveRemotePath(cleanBase, undefined, cleanHome);
      return resolveRemotePath(`${absBase}/${trimmed}`, undefined, cleanHome);
    }
    // 尚不知 home 真实路径时，相对路径在 `~` 下尽量保持安全规整（遇到超出 `~` 的 `..` 则放弃解析）。
    const baseParts = cleanBase === "~" ? [] : cleanBase.slice(2).split("/").filter(Boolean);
    for (const part of trimmed.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (baseParts.length === 0) return "";
        baseParts.pop();
      } else {
        baseParts.push(part);
      }
    }
    return baseParts.length === 0 ? "~" : `~/${baseParts.join("/")}`;
  }
  const norm = normalizeSegments(`${cleanBase}/${trimmed}`);
  return norm ? `/${norm}` : "/";
}

function normalizeSegments(path: string): string {
  const stack: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

/** 为 POSIX shell 安全转义单个路径参数（简单路径免引号，含空格/特殊字符走单引号转义）。 */
export function quotePosixShellArg(value: string): string {
  if (!value) return "''";
  if (/^[A-Za-z0-9_./~:@+-]+$/u.test(value)) return value;
  return `'${value.replace(/'/gu, "'\\''")}'`;
}

/** 把一行内的退格（\x08）、回车（\r）与清至行尾（\x1b[K）折叠成用户最终看到的文本。 */
function collapseTerminalLine(raw: string): string {
  // 把 \x1b[K / \x1b[0K 替换成私有哨兵字符，便于先剥掉其它 ANSI 序列再按字符回放。
  const EL_SENTINEL = "\uE000";
  const cleaned = raw.replace(ANSI_EL_TO_END, EL_SENTINEL).replace(ANSI_NON_EL_RE, "");
  const chars: string[] = [];
  let cursor = 0;
  for (let index = 0; index < cleaned.length; index += 1) {
    const ch = cleaned[index]!;
    if (ch === "\r") {
      cursor = 0;
      continue;
    }
    if (ch === "\b") {
      if (cursor > 0) cursor -= 1;
      continue;
    }
    if (ch === EL_SENTINEL) {
      chars.length = cursor;
      continue;
    }
    if (ch.charCodeAt(0) < 0x20 && ch !== "\t") continue;
    chars[cursor] = ch;
    cursor += 1;
  }
  return chars.join("").trimEnd();
}

/** 从标准提示符行提取路径（只接受 `/` 或 `~` 开头的明确路径，忽略 CentOS 基名提示符）。 */
function extractPromptPath(line: string): string | undefined {
  const matched = PROMPT_LINE_RE.exec(line);
  const head = matched?.groups?.head;
  if (!head) return undefined;
  const split = splitPromptHead(head);
  if (!split) return undefined;
  let after = split.after;
  if (after.endsWith("]")) after = after.slice(0, -1);
  if (after.startsWith(":") || after.startsWith(" ")) after = after.slice(1);
  const candidate = after.trim();
  if (!candidate) return undefined;
  if (candidate === "~" || candidate.startsWith("~/")) return resolveRemotePath(candidate);
  if (candidate.startsWith("/")) return resolveRemotePath(candidate);
  return undefined;
}

/** 提取一行中位于提示符 sigil 之后的命令正文；无提示符时返回整行去首尾空白。 */
function extractCommandAfterPrompt(line: string): { hasPrompt: boolean; command: string } {
  const matched = PROMPT_LINE_RE.exec(line);
  if (matched) {
    return { hasPrompt: true, command: line.slice(matched[0].length).trim() };
  }
  const generic = GENERIC_PROMPT_RE.exec(line);
  if (generic) {
    return { hasPrompt: true, command: line.slice(generic[0].length).trim() };
  }
  return { hasPrompt: false, command: line.trim() };
}

/** 判定命令是否为 `pwd`（含 `pwd -P` / `pwd -L` / `... && pwd` / `... ; pwd`）。 */
function isPwdCommand(line: string): boolean {
  const { command } = extractCommandAfterPrompt(line);
  if (!command) return false;
  return /^(?:.+?(?:&&|;)\s*)?pwd(?:\s+-[LP]+)*$/u.test(command);
}

/** 判定一行是否为合法的 `pwd` 输出（单行 POSIX 绝对路径，排除提示符与报错文案）。 */
function parsePwdOutputLine(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.length > 4096) return undefined;
  if (PROMPT_LINE_RE.test(trimmed)) return undefined;
  if (/:\s*(?:No such file|not a directory|Permission denied|command not found)/iu.test(trimmed)) return undefined;
  return resolveRemotePath(trimmed);
}

/** 从简单 `cd` 命令提取目标路径参数；含变量/通配符/管道/`cd -` 等复杂形态返回 undefined。 */
function extractCdTarget(line: string): string | undefined {
  const { hasPrompt, command } = extractCommandAfterPrompt(line);
  if (!hasPrompt || !command) return undefined;
  if (command === "cd") return "~";
  const matched = /^cd\s+(.+)$/u.exec(command);
  if (!matched) return undefined;
  let arg = matched[1]!.trim();
  if (!arg || arg === "-" || arg === "--") return undefined;
  // 去掉可选 `-- `
  if (arg.startsWith("-- ")) arg = arg.slice(3).trim();
  if (!arg || arg === "-") return undefined;

  let unquoted: string;
  if (arg.startsWith("'") && arg.endsWith("'") && arg.length >= 2) {
    unquoted = arg.slice(1, -1).replace(/'\\''/gu, "'");
    if (unquoted.includes("'")) return undefined;
  } else if (arg.startsWith('"') && arg.endsWith('"') && arg.length >= 2) {
    unquoted = arg.slice(1, -1);
    if (/[$`\\"]/u.test(unquoted)) return undefined;
  } else {
    // 非引号形式不允许空白或 shell 元字符（多参数、管道、子命令、变量、通配符一概不猜）。
    if (/[\s$`*?;&|<>()'"\\]/u.test(arg)) return undefined;
    unquoted = arg;
  }
  return unquoted || undefined;
}

function isPromptLine(line: string): boolean {
  return PROMPT_LINE_RE.test(line) || GENERIC_PROMPT_RE.test(line);
}

function extractOscPaths(text: string): string[] {
  const results: string[] = [];
  OSC_CWD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OSC_CWD_RE.exec(text)) !== null) {
    const raw = match[1] ?? match[2];
    if (!raw) continue;
    let decoded = raw;
    if (match[1] !== undefined) {
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        decoded = raw;
      }
    }
    if (decoded.startsWith("/")) results.push(resolveRemotePath(decoded));
  }
  return results;
}

export function createSshCwdTracker(): SshCwdTracker {
  let oscRemainder = "";
  let lineBuffer = "";
  let lastPath: string | undefined;
  let awaitingPwdOutput = false;
  let pendingCdTarget: string | undefined;

  const commit = (
    path: string,
    source: SshCwdUpdate["source"],
    force: boolean,
    currentUpdate: SshCwdUpdate | undefined
  ): SshCwdUpdate | undefined => {
    if (!path) return currentUpdate;
    // 同一个 chunk 内若已有显式 pwd 更新，不被紧随其后的提示符（如 `~`）覆盖。
    if (currentUpdate?.source === "pwd" && source !== "pwd") return currentUpdate;
    if (!force && path === lastPath) return currentUpdate;
    lastPath = path;
    return { path, source, force };
  };

  const reset = (): void => {
    oscRemainder = "";
    lineBuffer = "";
    lastPath = undefined;
    awaitingPwdOutput = false;
    pendingCdTarget = undefined;
  };

  const feed = (chunk: string): SshCwdUpdate | undefined => {
    if (!chunk) return undefined;
    let update: SshCwdUpdate | undefined;

    // 1. 扫描 OSC 7 / OSC 9;9（支持跨 chunk 截断的 OSC 序列）。
    const oscScan = oscRemainder + chunk;
    const oscPaths = extractOscPaths(oscScan);
    for (const path of oscPaths) {
      update = commit(path, "osc", false, update);
    }
    const lastEsc = oscScan.lastIndexOf("\x1b]");
    if (lastEsc >= 0) {
      const tail = oscScan.slice(lastEsc);
      const closed = tail.includes("\x07") || tail.includes("\x1b\\");
      oscRemainder = !closed && tail.length < 1024 ? tail : "";
    } else {
      oscRemainder = "";
    }

    // 2. 按换行切分：完整行与行尾未换行的活动提示符行分别处理。
    const combined = lineBuffer + chunk;
    const parts = combined.split("\n");
    lineBuffer = parts.pop() ?? "";
    if (lineBuffer.length > 4096) lineBuffer = lineBuffer.slice(-4096);

    for (const rawLine of parts) {
      const line = collapseTerminalLine(rawLine);

      if (awaitingPwdOutput) {
        awaitingPwdOutput = false;
        const pwdPath = parsePwdOutputLine(line);
        if (pwdPath) {
          pendingCdTarget = undefined;
          update = commit(pwdPath, "pwd", true, update);
          continue;
        }
      }

      // cd 命令之后若冒出非空输出行（例如 "No such file or directory"），说明 cd 失败或输出了额外信息，放弃推断。
      if (pendingCdTarget !== undefined) {
        if (line.trim() !== "" && !isPromptLine(line)) {
          pendingCdTarget = undefined;
        }
      }

      if (isPwdCommand(line)) {
        awaitingPwdOutput = true;
        pendingCdTarget = undefined;
        continue;
      }

      const cdTarget = extractCdTarget(line);
      if (cdTarget) {
        const promptBeforeCd = extractPromptPath(line);
        const base = promptBeforeCd ?? lastPath;
        const resolved = resolveRemotePath(cdTarget, base);
        pendingCdTarget = resolved && (resolved.startsWith("/") || resolved === "~" || resolved.startsWith("~/")) ? resolved : undefined;
        continue;
      }

      const promptPath = extractPromptPath(line);
      if (promptPath) {
        if (pendingCdTarget !== undefined) pendingCdTarget = undefined;
        update = commit(promptPath, "prompt", false, update);
      }
    }

    // 3. 检查当前停在光标处的未换行提示符（绝大多数 shell 提示符不以 \n 结尾）。
    if (lineBuffer) {
      const activeLine = collapseTerminalLine(lineBuffer);
      if (activeLine && isPromptLine(activeLine)) {
        if (awaitingPwdOutput) awaitingPwdOutput = false;
        const promptPath = extractPromptPath(activeLine);
        if (promptPath) {
          pendingCdTarget = undefined;
          update = commit(promptPath, "prompt", false, update);
        } else if (pendingCdTarget !== undefined) {
          const target = pendingCdTarget;
          pendingCdTarget = undefined;
          update = commit(target, "cd", false, update);
        }
      }
    }

    return update;
  };

  return {
    feed,
    current: () => lastPath,
    reset
  };
}
