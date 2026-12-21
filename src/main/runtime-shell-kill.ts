import { createBashToolDefinition, createPowerShellToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveEffectiveShellPath } from "./runtime-pack.js";

/**
 * 可单独终止的 shell 工具（bash / powershell）。
 *
 * 任务面板此前对「运行中的终端」点停止只能发 session.abort——整个回合被中止。
 * 这里用同名 customTools 覆盖内建定义（AgentSession._refreshToolRegistry 对
 * customTools 按 name 后写胜出），工厂与选项和 Pi 内部构造完全一致，schema /
 * description 字节不变，不影响请求前缀缓存。包装只在 execute 一层：
 *
 * - Windows Git Bash（MSYS2）高危根遍历护栏：在执行前拦截 `find /`（未排除
 *   `/proc`）及直接遍历 `/proc/registry*` 的命令，避免扫入虚拟注册表视图触发
 *   `HKEY` 句柄泄露与长时间挂死；拦截说明落工具回执，不占系统提示词前缀；
 * - 缺省安全超时（300s）：模型未显式传 `timeout` 时补齐兜底上限，显式传值
 *   时原样透传；
 * - 每次调用派生独立 AbortController，同时桥接运行级 abort 信号（整回合适别
 *   中止时行为与原内建工具完全相同）与用户按命令终止；
 * - 用户终止 → controller.abort() → Pi exec 层杀进程树并抛 "aborted" → 内建
 *   工具抛 `…\n\nCommand aborted` → 包装层识别为用户终止，把状态行改写为
 *   「用户已终止」说明后重新抛出。agent loop 把工具错误作为 error 结果回给
 *   模型并继续本轮（会话不中止），模型据此知道命令被用户停止；
 * - kill() 以 Pi 的 toolCallId（即 ToolExecution.id）定位在途调用；未在执行
 *   时返回 false。
 */

/** 模型可见的终止说明：替换内建工具的 "Command aborted" 状态行。 */
export const USER_KILL_NOTICE = "用户在任务面板手动终止了这条命令的进程（会话未中止，其余工作不受影响）。以上是终止前已捕获的输出，请基于当前进度继续任务。";

/** 默认单条命令安全超时（秒）：模型未显式传 timeout 时生效，防止无界命令永久挂死。 */
export const DEFAULT_SHELL_TIMEOUT_SEC = 300;

/** Windows Git Bash 根路径/虚拟注册表拦截回执前缀。 */
export const WINDOWS_BASH_ROOT_SCAN_BLOCK_PREFIX =
  "已拦截高危命令：Windows Git Bash（MSYS2）下禁止递归遍历根目录 `/` 或 `/proc/registry*`";

const PROC_REGISTRY_PATH_RE = /^\/proc\/registry(?:32|64)?(?:\/|$)/iu;
const REDIRECTION_TOKEN_RE = /^(?:\d*|&)[<>]+/u;
const BARE_REDIRECTION_RE = /^(?:\d*|&)(?:>>?|<<?|<>|>&|<&)$/u;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const SIMPLE_WRAPPERS = new Set(["command", "builtin", "nohup", "time", "exec", "sudo"]);
const SHELL_NAMES = new Set(["bash", "sh", "dash", "zsh"]);
const DIRECT_REGISTRY_WALKERS = new Set(["ls", "du", "tree", "tar", "cp", "stat"]);
const GREP_LIKE_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);

function normalizePosixPath(raw: string): string {
  if (!raw.startsWith("/")) return raw;
  const collapsed = raw.replace(/\/+/gu, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

function commandBasename(token: string): string {
  const base = token.replace(/^.*[\\/]/u, "").toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

/**
 * 轻量切分 bash 命令为若干简单命令的 token 数组：
 * - 尊重单/双引号与反斜杠转义（单引号内字面量不会被误拆或当作命令替换）；
 * - 按未引号的 `;` `|` `&` `\n` `(` `)` 切段；
 * - 提取未在单引号内的 `$(...)` 与反引号命令替换体递归切分。
 */
function splitShellCommands(command: string): string[][] {
  const segments: string[][] = [];
  const substitutions: string[] = [];
  let currentSegment: string[] = [];
  let currentToken = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  const pushToken = (): void => {
    if (hasToken) {
      currentSegment.push(currentToken);
      currentToken = "";
      hasToken = false;
    }
  };
  const pushSegment = (): void => {
    pushToken();
    if (currentSegment.length > 0) {
      segments.push(currentSegment);
      currentSegment = [];
    }
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else currentToken += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && i + 1 < command.length) {
        const next = command[i + 1]!;
        if (next === '"' || next === "\\" || next === "$" || next === "`" || next === "\n") {
          if (next !== "\n") currentToken += next;
          i += 1;
          continue;
        }
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "$" && command[i + 1] === "(") {
        const end = findCommandSubstitutionEnd(command, i + 2);
        if (end !== -1) {
          substitutions.push(command.slice(i + 2, end));
          i = end;
          continue;
        }
      }
      if (ch === "`") {
        const end = findBacktickEnd(command, i + 1);
        if (end !== -1) {
          substitutions.push(command.slice(i + 1, end));
          i = end;
          continue;
        }
      }
      currentToken += ch;
      continue;
    }

    // 未在引号内
    if (ch === "\\" && i + 1 < command.length) {
      const next = command[i + 1]!;
      if (next !== "\n") {
        currentToken += next;
        hasToken = true;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "#" && !hasToken) {
      while (i < command.length && command[i] !== "\n") i += 1;
      pushSegment();
      continue;
    }
    if (ch === "$" && command[i + 1] === "(") {
      const end = findCommandSubstitutionEnd(command, i + 2);
      if (end !== -1) {
        substitutions.push(command.slice(i + 2, end));
        hasToken = true;
        i = end;
        continue;
      }
    }
    if (ch === "`") {
      const end = findBacktickEnd(command, i + 1);
      if (end !== -1) {
        substitutions.push(command.slice(i + 1, end));
        hasToken = true;
        i = end;
        continue;
      }
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      pushToken();
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|" || ch === "&" || ch === "(" || ch === ")") {
      pushSegment();
      continue;
    }
    currentToken += ch;
    hasToken = true;
  }
  pushSegment();

  for (const sub of substitutions) {
    segments.push(...splitShellCommands(sub));
  }
  return segments;
}

function findCommandSubstitutionEnd(command: string, start: number): number {
  let depth = 1;
  let quote: "'" | '"' | null = null;
  for (let i = start; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") { i += 1; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "\\") { i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findBacktickEnd(command: string, start: number): number {
  for (let i = start; i < command.length; i += 1) {
    const ch = command[i]!;
    if (ch === "\\") { i += 1; continue; }
    if (ch === "`") return i;
  }
  return -1;
}

function stripRedirections(tokens: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (BARE_REDIRECTION_RE.test(token)) {
      i += 1;
      continue;
    }
    if (REDIRECTION_TOKEN_RE.test(token)) continue;
    result.push(token);
  }
  return result;
}

function unwrapCommandPrefix(tokens: string[]): string[] {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (ENV_ASSIGNMENT_RE.test(token)) {
      index += 1;
      continue;
    }
    const cmd = commandBasename(token);
    if (SIMPLE_WRAPPERS.has(cmd)) {
      index += 1;
      continue;
    }
    if (cmd === "env") {
      index += 1;
      while (index < tokens.length) {
        const arg = tokens[index]!;
        if (arg === "--") { index += 1; break; }
        if (arg === "-u" || arg === "-C" || arg === "-S" || arg === "--unset" || arg === "--chdir") {
          index += 2;
          continue;
        }
        if (arg.startsWith("-") || ENV_ASSIGNMENT_RE.test(arg)) {
          index += 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (cmd === "timeout") {
      index += 1;
      while (index < tokens.length) {
        const arg = tokens[index]!;
        if (arg === "--") { index += 1; break; }
        if (arg === "-s" || arg === "-k" || arg === "--signal" || arg === "--kill-after") {
          index += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          index += 1;
          continue;
        }
        // 跳过 DURATION 位置参数
        index += 1;
        break;
      }
      continue;
    }
    if (cmd === "nice") {
      index += 1;
      if (index < tokens.length && (tokens[index] === "-n" || tokens[index] === "--adjustment")) {
        index += 2;
      } else if (index < tokens.length && /^-\d+$/u.test(tokens[index]!)) {
        index += 1;
      }
      continue;
    }
    break;
  }
  return tokens.slice(index);
}

function findMaxDepth(exprTokens: string[]): number | undefined {
  for (let i = 0; i < exprTokens.length - 1; i += 1) {
    if (exprTokens[i] === "-maxdepth") {
      const parsed = Number(exprTokens[i + 1]);
      if (Number.isInteger(parsed) && parsed >= 0) return parsed;
    }
  }
  return undefined;
}

function findPrunesTarget(exprTokens: string[], target: "proc" | "registry"): boolean {
  if (!exprTokens.includes("-prune")) return false;
  for (let i = 0; i < exprTokens.length - 1; i += 1) {
    const flag = exprTokens[i]!;
    const pattern = exprTokens[i + 1]!;
    if (flag === "-path" || flag === "-ipath" || flag === "-wholename" || flag === "-iwholename") {
      if (target === "proc" && /^(?:\*?\/)?proc(?:\/?\*)?$/iu.test(pattern)) return true;
      if (target === "registry" && /^(?:\/proc\/|\*\/)?registry\*$/iu.test(pattern)) return true;
    } else if (flag === "-name" || flag === "-iname") {
      if (target === "proc" && /^proc$/iu.test(pattern)) return true;
      if (target === "registry" && /^registry\*$/iu.test(pattern)) return true;
    } else if (flag === "-regex" || flag === "-iregex") {
      if (target === "proc" && /\/proc(?![/a-z0-9_])/iu.test(pattern)) return true;
      if (target === "registry" && /registry(?:\.\*|\*|\(\?:32\|64\))/iu.test(pattern)) return true;
    }
  }
  return false;
}

function checkFindCommand(args: string[]): string | undefined {
  let index = 0;
  // GNU/POSIX find 的前置选项位于搜索路径之前
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === "-H" || arg === "-L" || arg === "-P" || /^-O\d+$/u.test(arg)) {
      index += 1;
      continue;
    }
    if (arg === "-D") {
      index += 2;
      continue;
    }
    break;
  }
  const paths: string[] = [];
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === "(" || arg === ")" || arg === "!" || arg === "," || arg.startsWith("-")) break;
    paths.push(arg);
    index += 1;
  }
  const exprTokens = args.slice(index);
  const maxDepth = findMaxDepth(exprTokens);
  const hasXdev = exprTokens.includes("-xdev") || exprTokens.includes("-mount");

  for (const rawPath of paths) {
    const normalized = normalizePosixPath(rawPath);
    if (PROC_REGISTRY_PATH_RE.test(normalized)) {
      return `检测到 \`find ${rawPath}\` 直接遍历虚拟注册表路径`;
    }
    if (normalized.toLowerCase() === "/proc") {
      if ((maxDepth !== undefined && maxDepth <= 1) || findPrunesTarget(exprTokens, "registry")) continue;
      return `检测到 \`find ${rawPath}\` 未排除 \`/proc/registry*\``;
    }
    if (normalized === "/") {
      if (hasXdev || (maxDepth !== undefined && maxDepth <= 1) || findPrunesTarget(exprTokens, "proc")) continue;
      return "检测到 `find /` 未排除 `/proc`（会递归扫入 `/proc/registry/HKEY_CLASSES_ROOT`）";
    }
  }
  return undefined;
}

function checkFdCommand(args: string[]): string | undefined {
  const valueFlags = new Set([
    "-d", "--max-depth", "--maxdepth", "--min-depth", "--exact-depth",
    "-e", "--extension", "-E", "--exclude", "-t", "--type", "-S", "--size",
    "-c", "--color", "-j", "--threads", "-x", "--exec", "-X", "--exec-batch",
    "--changed-within", "--changed-before", "--ignore-file", "--max-results",
    "--search-path", "--base-directory"
  ]);
  const explicitPaths: string[] = [];
  const positionals: string[] = [];
  let excludesProc = false;
  let maxDepth: number | undefined;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      const value = eq === -1 ? args[i + 1] : arg.slice(eq + 1);
      if ((flag === "-E" || flag === "--exclude") && value && /^(?:\*?\/)?proc(?:\/?\*)?$/iu.test(value)) {
        excludesProc = true;
      }
      if ((flag === "-d" || flag === "--max-depth" || flag === "--maxdepth") && value !== undefined) {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed >= 0) maxDepth = parsed;
      }
      if ((flag === "--search-path" || flag === "--base-directory") && value) {
        explicitPaths.push(value);
      }
      if (eq === -1 && valueFlags.has(flag)) i += 1;
      continue;
    }
    positionals.push(arg);
  }

  // fd 的位置参数：第 1 个是 pattern，第 2 个起是 search paths
  const searchPaths = [...explicitPaths, ...positionals.slice(1)];
  for (const rawPath of searchPaths) {
    const normalized = normalizePosixPath(rawPath);
    if (PROC_REGISTRY_PATH_RE.test(normalized)) {
      return `检测到 \`fd\` 直接遍历虚拟注册表路径 \`${rawPath}\``;
    }
    if (normalized.toLowerCase() === "/proc") {
      if (maxDepth !== undefined && maxDepth <= 1) continue;
      return `检测到 \`fd\` 遍历 \`${rawPath}\`（会进入 \`/proc/registry*\`）`;
    }
    if (normalized === "/") {
      if (excludesProc || (maxDepth !== undefined && maxDepth <= 1)) continue;
      return "检测到 `fd` 从根目录 `/` 搜索且未排除 `/proc`";
    }
  }
  return undefined;
}

function checkGrepLikeCommand(cmd: string, args: string[]): string | undefined {
  const valueFlags = new Set([
    "-e", "--regexp", "-f", "--file", "-m", "--max-count", "-A", "-B", "-C",
    "--after-context", "--before-context", "--context", "-g", "--glob",
    "--iglob", "-t", "--type", "-T", "--type-not", "--include", "--exclude", "--exclude-dir"
  ]);
  let hasExplicitPattern = false;
  let afterDoubleDash = false;
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      if (flag === "-e" || flag === "--regexp" || flag === "-f" || flag === "--file") {
        hasExplicitPattern = true;
      }
      if (eq === -1 && valueFlags.has(flag)) i += 1;
      continue;
    }
    positionals.push(arg);
  }

  const paths = hasExplicitPattern ? positionals : positionals.slice(1);
  for (const rawPath of paths) {
    const normalized = normalizePosixPath(rawPath);
    if (PROC_REGISTRY_PATH_RE.test(normalized)) {
      return `检测到 \`${cmd}\` 搜索虚拟注册表路径 \`${rawPath}\``;
    }
  }
  return undefined;
}

/**
 * 检查 bash 命令行在 Windows Git Bash（MSYS2）下是否存在高危根路径/虚拟注册表遍历。
 * 返回命中原因文案；安全命令返回 undefined。
 */
export function findWindowsBashHazard(command: string, depth = 0): string | undefined {
  if (depth > 3 || !command.trim()) return undefined;
  for (const rawSegment of splitShellCommands(command)) {
    const segment = unwrapCommandPrefix(stripRedirections(rawSegment));
    if (segment.length === 0) continue;
    const cmd = commandBasename(segment[0]!);
    const args = segment.slice(1);

    if (cmd === "find") {
      const hit = checkFindCommand(args);
      if (hit) return hit;
      continue;
    }
    if (cmd === "fd" || cmd === "fdfind") {
      const hit = checkFdCommand(args);
      if (hit) return hit;
      continue;
    }
    if (DIRECT_REGISTRY_WALKERS.has(cmd)) {
      for (const arg of args) {
        if (arg.startsWith("-")) continue;
        if (PROC_REGISTRY_PATH_RE.test(normalizePosixPath(arg))) {
          return `检测到 \`${cmd} ${arg}\` 直接访问虚拟注册表路径`;
        }
      }
      continue;
    }
    if (GREP_LIKE_COMMANDS.has(cmd)) {
      const hit = checkGrepLikeCommand(cmd, args);
      if (hit) return hit;
      continue;
    }
    if (SHELL_NAMES.has(cmd)) {
      for (let i = 0; i < args.length - 1; i += 1) {
        if (/^-[a-zA-Z]*c$/u.test(args[i]!)) {
          const hit = findWindowsBashHazard(args[i + 1]!, depth + 1);
          if (hit) return hit;
          break;
        }
      }
      continue;
    }
    if (cmd === "eval" && args.length > 0) {
      const hit = findWindowsBashHazard(args.join(" "), depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

function formatWindowsBashHazardError(reason: string): string {
  return [
    `${WINDOWS_BASH_ROOT_SCAN_BLOCK_PREFIX}（${reason}）。`,
    "在 Windows Git Bash 下遍历 `/` 会进入虚拟注册表 `/proc/registry/HKEY_CLASSES_ROOT`，触发内核注册表句柄泄露并长时间卡死，且 `/` 下并不包含本地盘符文件。",
    "请改为：",
    "1. 指定具体搜索目录（如当前工作区 `.`、`/d/...`、`\"$TEMP\"`）；",
    "2. 或优先使用内置 `find` / `ls` 工具；",
    "3. 若确需从 `/` 搜索，请显式排除 `/proc`（如 `find / -path /proc -prune -o ...` 或加 `-xdev`）。"
  ].join("\n");
}

export interface KillableShellTools {
  /** 与被替换内建工具同名的定义（bash / powershell），交给 customTools。 */
  tools: ToolDefinition[];
  /** 终止一条在途 shell 调用（杀进程树）；id 不在执行中时返回 false。 */
  kill(toolCallId: string): boolean;
}

export function buildKillableShellTools(options: {
  cwd: string;
  /** 与内建 bash 相同的来源：SettingsManager.getShellCommandPrefix()。 */
  commandPrefix?: string;
  /** SettingsManager.getShellPath()。 */
  shellPath?: string;
  /** 未显式传 timeout 时的缺省安全超时（秒）；默认 300s。 */
  defaultTimeoutSec?: number;
  /** 测试注入用平台标识；缺省 process.platform。 */
  platform?: NodeJS.Platform;
}): KillableShellTools {
  const pending = new Map<string, () => void>();
  const defaultTimeoutSec = options.defaultTimeoutSec ?? DEFAULT_SHELL_TIMEOUT_SEC;
  const platform = options.platform ?? process.platform;
  const bash = createBashToolDefinition(options.cwd, { commandPrefix: options.commandPrefix, shellPath: resolveEffectiveShellPath(options.shellPath, { platform }) });
  const powershell = createPowerShellToolDefinition(options.cwd);
  return {
    tools: [
      wrapKillable(bash, pending, { defaultTimeoutSec, guardWindowsBash: platform === "win32" }),
      wrapKillable(powershell, pending, { defaultTimeoutSec, guardWindowsBash: false })
    ],
    kill(toolCallId) {
      const kill = pending.get(toolCallId);
      if (!kill) return false;
      kill();
      return true;
    }
  };
}

/**
 * Windows Git Bash 失败回执轻提示（零前缀开销，仅在命令失败且 guardWindowsBash=true 时追加）。
 * 覆盖三类高频跨子系统陷阱：
 * 1) `/tmp/` 与 Windows 原生 python/node 不互通（报 ENOENT: D:\tmp\...）；
 * 2) CMD 的 `cd /d` 误用于 bash（报 cd: too many arguments）；
 * 3) bash 双引号包裹 powershell 导致 `$变量` 提前展开为空报语法错误。
 */
export function appendWindowsBashErrorHint(command: string, errorMessage: string): string {
  const hints: string[] = [];

  const isMissingFile = /ENOENT|No such file or directory|FileNotFoundError/iu.test(errorMessage);
  const hitsTmpDrive = /[A-Za-z]:\\tmp\\/iu.test(errorMessage) || (/(?:^|[\s'"<>:=])\/tmp\//u.test(command) && /\b(?:python3?|node)(?:\.exe)?\b/iu.test(command));
  if (isMissingFile && hitsTmpDrive) {
    hints.push("[Windows Git Bash 提示] Git Bash 的 /tmp 与 Windows 原生 python/node 不互通（原生程序会把 /tmp 当成当前盘符根目录如 D:\\tmp）。请改用工作区内 .pidesktop/tmp/、\"$TMPDIR\" 或 stdin 管道传数据。");
  }

  if (/cd:\s*too many arguments/iu.test(errorMessage) && /\bcd\s+\/d\b/iu.test(command)) {
    hints.push("[Windows Git Bash 提示] Git Bash 的 cd 不支持 CMD 的 /d 参数，请直接用 cd \"/d/...\" 或 cd \"D:/...\"。");
  }

  const callsPowerShell = /\b(?:powershell|pwsh)(?:\.exe)?\b/iu.test(command);
  const hasDoubleQuotedVar = /"[^"]*(?<!\\)\$[A-Za-z_{]/.test(command);
  const looksLikePsSyntaxError = /ParserError|表达式中缺少|missing expression|if\s*\(\s*\)/iu.test(errorMessage);
  if (callsPowerShell && hasDoubleQuotedVar && looksLikePsSyntaxError) {
    hints.push("[Windows Git Bash 提示] bash 双引号会提前把 PowerShell 的 $变量 展开为空；请改用单引号包脚本、heredoc 或直接调用 powershell 工具。");
  }

  return hints.length > 0 ? `${errorMessage}\n\n${hints.join("\n")}` : errorMessage;
}

function wrapKillable(
  base: ToolDefinition<any, any, any>,
  pending: Map<string, () => void>,
  guard: { defaultTimeoutSec: number; guardWindowsBash: boolean }
): ToolDefinition {
  return {
    ...base,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const recordParams = params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
      const rawCommand = typeof recordParams?.command === "string" ? recordParams.command : "";
      if (guard.guardWindowsBash && rawCommand) {
        const hazard = findWindowsBashHazard(rawCommand);
        if (hazard) throw new Error(formatWindowsBashHazardError(hazard));
      }
      const effectiveParams = recordParams && recordParams.timeout === undefined && guard.defaultTimeoutSec > 0
        ? { ...recordParams, timeout: guard.defaultTimeoutSec }
        : params;
      const controller = new AbortController();
      let killedByUser = false;
      const forwardAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", forwardAbort, { once: true });
      }
      pending.set(toolCallId, () => {
        killedByUser = true;
        controller.abort();
      });
      try {
        return await base.execute(toolCallId, effectiveParams, controller.signal, onUpdate, ctx);
      } catch (error) {
        // 仅用户按命令终止时改写状态行；整回合适别中止（killedByUser=false）
        // 与其它失败原样透传，保持内建工具既有语义。
        if (killedByUser && error instanceof Error && /(?:\n\n)?Command aborted$/u.test(error.message)) {
          const text = error.message.replace(/(?:\n\n)?Command aborted$/u, "");
          throw new Error(`${text ? `${text}\n\n` : ""}${USER_KILL_NOTICE}`);
        }
        if (guard.guardWindowsBash && rawCommand && error instanceof Error) {
          const enriched = appendWindowsBashErrorHint(rawCommand, error.message);
          if (enriched !== error.message) throw new Error(enriched);
        }
        throw error;
      } finally {
        pending.delete(toolCallId);
        if (signal) signal.removeEventListener("abort", forwardAbort);
      }
    }
  };
}
