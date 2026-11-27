// 子 shell 命令归一化：把 Windows 的 cmd 方言重定向改写成语义正确的空设备。
//
// 病根：PiDesktop 的 bash 工具在 Windows 走 Git Bash（pi 的 getShellConfig 优先
// Git for Windows——这是刻意的，`test -f`、`&&`、管道才有 POSIX 语义），但模型
// 在 Windows 语境里习惯写 cmd 方言：`git log 2>nul`、`cd /d X 2>nul`。`2>nul`
// 在 bash 里**不是**「丢弃 stderr」，而是「把 stderr 重定向进当前目录一个名叫
// nul 的普通文件」：命令在哪个目录跑，nul 就落在哪儿。实测证据：多个工作区根
// 部的 nul 内容正是 `/usr/bin/bash: line 1: cd: too many arguments` 这类被吞掉
// 的 stderr。PowerShell 同理（`2>nul` 在 pwsh 里也会创建文件）。
//
// 这里在 tool_call 阶段把重定向目标改写成各 shell 真正的空设备：
// bash → /dev/null，powershell → $null。pi 在执行前对工具参数做了
// structuredClone（validateToolArguments），所以改写只落在执行用的那份副本上：
// transcript 里模型与用户看到的仍是它自己写的命令。
//
// 只动**引号外、紧跟重定向符**的裸 nul：
// - `>nul.txt`、`>nulls`、`>nul.log` 是正常文件名，原样保留；
// - 引号内的文本（`echo "a > nul b"`）是内容而不是重定向，不动；引号未闭合时
//   后续都算引号内，宁可漏改也不改坏；
// - 非 Windows、非 bash/powershell 工具（ssh_exec 跑在远端 Linux、write 写文件）
//   一律原样返回。

import type { InlineExtension } from "@earendil-works/pi-coding-agent";

/** 空设备目标按 shell 方言区分。 */
const EMPTY_DEVICE: Record<string, string> = {
  bash: "/dev/null",
  powershell: "$null"
};

/** 紧跟 `nul` 出现这些字符说明它是一个更长文件名的开头，不是设备名。 */
const NAME_CONTINUATION = /[A-Za-z0-9_.\-\\/]/u;

/**
 * 把命令里引号外的 `>nul` / `2>nul` / `>>nul` / `&> nul` 等重定向目标换成 `device`。
 * 纯函数，便于单测与复用（todo 验收命令与 bash 工具同源）。
 */
export function rewriteNulRedirections(command: string, device: string): string {
  let out = "";
  let i = 0;
  let quote: "'" | '"' | undefined;
  while (i < command.length) {
    const ch = command[i];
    if (ch === undefined) break;
    if (quote !== undefined) {
      // 双引号内只有反斜杠转义生效，单引号内没有转义——写回原字节即可，
      // 只需要正确找到配对的那一个引号。
      if (quote === '"' && ch === "\\" && i + 1 < command.length) {
        out += ch + command[i + 1];
        i += 2;
        continue;
      }
      out += ch;
      if (ch === quote) quote = undefined;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    // 引号外的反斜杠同样要吃掉下一个字符，避免把 `\"` 当成引号起点。
    if (ch === "\\" && i + 1 < command.length) {
      out += ch + command[i + 1];
      i += 2;
      continue;
    }
    if (ch !== ">") {
      out += ch;
      i += 1;
      continue;
    }
    // 重定向符原样写回（fd 前缀如 `2`、`&`、`*` 上一轮已按普通字符写出），
    // 再吃掉可能的第二个 `>`（追加重定向）。
    out += ch;
    i += 1;
    if (command[i] === ">") {
      out += ">";
      i += 1;
    }
    const spacesStart = i;
    while (command[i] === " ") i += 1;
    const spaces = command.slice(spacesStart, i);
    if (command.slice(i, i + 3).toLowerCase() === "nul" && !NAME_CONTINUATION.test(command[i + 3] ?? "")) {
      out += spaces + device;
      i += 3;
      continue;
    }
    out += spaces;
  }
  return out;
}

/**
 * 按工具与平台归一化一条命令。非 Windows / 非 shell 工具 / 无可改内容时原样返回，
 * 调用方可以安全地「无条件调用再比较」。
 */
export function normalizeShellCommand(
  toolName: string,
  command: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== "win32") return command;
  const device = EMPTY_DEVICE[toolName];
  if (!device) return command;
  return rewriteNulRedirections(command, device);
}

export interface ShellNormalizeOptions {
  /** 便于测试注入；缺省读 process.platform。 */
  platform?: NodeJS.Platform;
}

/**
 * tool_call 阶段归一化模型交给 bash/powershell 的命令。
 *
 * 必须排在权限门之前：权限卡展示的应当是真正要执行的命令。pi 的
 * emitToolCall 顺序 await 各扩展的 handler、共享同一个 event.input 对象，
 * 所以在 handler 里改写字段会传递给后面的 handler 和工具执行本身。
 */
export function createShellNormalizeExtension(options?: ShellNormalizeOptions): InlineExtension {
  const platform = options?.platform ?? process.platform;
  return {
    name: "chat-anytime-shell-normalize",
    hidden: true,
    factory(pi) {
      pi.on("tool_call", (event) => {
        const input = event.input as Record<string, unknown> | undefined;
        const command = input?.command;
        if (!input || typeof command !== "string") return undefined;
        const next = normalizeShellCommand(event.toolName, command, platform);
        if (next !== command) input.command = next;
        return undefined;
      });
    }
  };
}
