import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { normalizePersonalWorkspaceKey } from "../shared/personal.js";
import type { AccessMode, PermissionRisk, PersonalPermissionRule } from "../shared/protocol.js";
import { permissionActionWithCap } from "./permissions.js";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * Personal 模式「三键审批」习得放行规则库：`<agentDir>/pidesktop-personal/permission-rules.json`。
 *
 * 安全红线：
 * 1. 规则键严格限定 `{ workspaceKey, toolName, commandPrefix? }`，绝不允许通配 `*` 或空工作区；
 * 2. 命中前必须先过 `PERSONAL_ACCESS_MODE_RANK` / `permissionActionWithCap` 宿主天花板检查
 *    （例如目标工作区上限为 `read-only` 时，任何写/命令规则都绝不会放行）；
 * 3. 命令类工具（bash/powershell/ssh_exec）前缀禁止含 shell 串联/重定向元字符（`&&`, `||`, `;`, `|`, `` ` ``, `$(`, `>`, `<`, 换行），
 *    匹配时也对完整命令做同一拒绝检查，防止 `git status && rm -rf /` 绕过 `git status` 放行规则；
 * 4. 原子落盘、坏 JSON 自动归零自愈，供设置页透明浏览与一键撤销。
 */

interface PersistedRulesFile {
  version: 1;
  rules: PersonalPermissionRule[];
}

const MAX_RULES = 200;
const COMMAND_TOOLS = new Set(["bash", "powershell", "ssh_exec"]);
/** 命令注入/串联元字符：含任意一项的命令绝不提取也不匹配持久自动放行前缀。 */
const SHELL_CHAIN_META_RE = /&&|\|\||[;|`<>]|\$\(|\r|\n/u;
const VALID_RISKS = new Set<PermissionRisk>(["write", "outside-workspace", "command", "browse", "ssh", "desktop"]);

export function personalPermissionRulesPath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "permission-rules.json");
}

/** 从命令文本提取安全的 1–2 词前缀（如 `"npm test"` / `"git status"`）；含串联元字符或通配符返回 undefined。 */
export function extractSafeCommandPrefix(command: unknown): string | undefined {
  if (typeof command !== "string") return undefined;
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes("*") || SHELL_CHAIN_META_RE.test(trimmed)) return undefined;
  const tokens = trimmed.split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return undefined;
  const first = tokens[0]!;
  if (!/^[A-Za-z0-9._:/\\-]+$/u.test(first)) return undefined;
  const second = tokens[1];
  const prefix = second && !second.startsWith("-") && /^[A-Za-z0-9._:/\\-]+$/u.test(second)
    ? `${first} ${second}`
    : first;
  return prefix.length <= 48 ? prefix.toLowerCase() : undefined;
}

/** 判断一条命令是否安全匹配某持久放行前缀（边界对齐且不含串联/重定向元字符）。 */
export function commandMatchesSafePrefix(command: unknown, prefix: string): boolean {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed || SHELL_CHAIN_META_RE.test(trimmed)) return false;
  const normalizedCmd = trimmed.replace(/\s+/gu, " ").toLowerCase();
  const normalizedPrefix = prefix.trim().replace(/\s+/gu, " ").toLowerCase();
  if (!normalizedPrefix || normalizedPrefix.includes("*")) return false;
  if (normalizedCmd === normalizedPrefix) return true;
  return normalizedCmd.startsWith(`${normalizedPrefix} `);
}

function normalizeRule(value: unknown): PersonalPermissionRule | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
  const workspaceKeyRaw = typeof raw.workspaceKey === "string" ? raw.workspaceKey.trim() : "";
  const toolName = typeof raw.toolName === "string" ? raw.toolName.trim() : "";
  const risk = VALID_RISKS.has(raw.risk as PermissionRisk) ? (raw.risk as PermissionRisk) : undefined;
  if (!id || !workspaceKeyRaw || workspaceKeyRaw === "*" || !toolName || toolName === "*" || !risk) return undefined;
  const workspaceKey = normalizePersonalWorkspaceKey(workspaceKeyRaw);
  const workspaceLabel = typeof raw.workspaceLabel === "string" && raw.workspaceLabel.trim()
    ? raw.workspaceLabel.trim()
    : (basename(workspaceKeyRaw) || workspaceKeyRaw);
  const commandPrefix = typeof raw.commandPrefix === "string" && raw.commandPrefix.trim() && !raw.commandPrefix.includes("*")
    ? raw.commandPrefix.trim().toLowerCase()
    : undefined;
  if (COMMAND_TOOLS.has(toolName) && !commandPrefix) return undefined;
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
  return {
    id,
    workspaceKey,
    workspaceLabel,
    toolName,
    ...(commandPrefix ? { commandPrefix } : {}),
    risk,
    createdAt
  };
}

export class PersonalPermissionRulesStore {
  private rules: PersonalPermissionRule[] | undefined;

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = () => Date.now(),
    private readonly warn: (message: string) => void = () => undefined
  ) {}

  private load(): PersonalPermissionRule[] {
    if (this.rules) return this.rules;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedRulesFile>;
      const rawList = Array.isArray(parsed?.rules) ? parsed.rules : [];
      this.rules = rawList
        .map((item) => normalizeRule(item))
        .filter((item): item is PersonalPermissionRule => Boolean(item))
        .slice(0, MAX_RULES);
    } catch {
      this.rules = [];
    }
    return this.rules;
  }

  private persist(): void {
    if (!this.rules) return;
    try {
      writeJsonAtomic(this.filePath, { version: 1, rules: this.rules } satisfies PersistedRulesFile);
    } catch (error) {
      this.warn(`写入个人总控放行规则失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  list(): PersonalPermissionRule[] {
    return this.load().map((item) => ({ ...item }));
  }

  /**
   * 尝试学习一条细粒度放行规则；对通配符、不安全串联命令或缺失工作区的请求返回 `undefined`（拒绝沉淀）。
   */
  add(input: {
    workspace: string;
    toolName: string;
    risk: PermissionRisk;
    args?: Record<string, unknown>;
    commandPrefix?: string;
  }): PersonalPermissionRule | undefined {
    const cleanWs = input.workspace.trim();
    const cleanTool = input.toolName.trim();
    if (!cleanWs || cleanWs === "*" || !cleanTool || cleanTool === "*" || !VALID_RISKS.has(input.risk)) {
      return undefined;
    }
    const workspaceKey = normalizePersonalWorkspaceKey(cleanWs);
    const workspaceLabel = basename(cleanWs) || cleanWs;
    let commandPrefix: string | undefined;
    if (COMMAND_TOOLS.has(cleanTool)) {
      commandPrefix = input.commandPrefix
        ? extractSafeCommandPrefix(input.commandPrefix)
        : extractSafeCommandPrefix(input.args?.command);
      if (!commandPrefix) return undefined;
    }
    const list = this.load();
    const existing = list.find((rule) =>
      rule.workspaceKey === workspaceKey
      && rule.toolName === cleanTool
      && (rule.commandPrefix ?? "") === (commandPrefix ?? "")
    );
    if (existing) return { ...existing };
    const created: PersonalPermissionRule = {
      id: `prule-${randomUUID().slice(0, 8)}`,
      workspaceKey,
      workspaceLabel,
      toolName: cleanTool,
      ...(commandPrefix ? { commandPrefix } : {}),
      risk: input.risk,
      createdAt: this.now()
    };
    list.unshift(created);
    if (list.length > MAX_RULES) list.length = MAX_RULES;
    this.persist();
    return { ...created };
  }

  revoke(id: string): { revoked?: PersonalPermissionRule; rules: PersonalPermissionRule[] } {
    const list = this.load();
    const idx = list.findIndex((item) => item.id === id);
    if (idx < 0) return { rules: this.list() };
    const [removed] = list.splice(idx, 1);
    this.persist();
    return { revoked: removed, rules: this.list() };
  }

  clear(): PersonalPermissionRule[] {
    this.rules = [];
    this.persist();
    return [];
  }

  /**
   * 判定当前工具调用是否命中持久放行规则。
   * 硬红线：若宿主 `ceilingMode`（受 `PERSONAL_ACCESS_MODE_RANK` 钳制）直接判定 `deny`，永不放行！
   */
  match(input: {
    workspace: string | undefined;
    toolName: string;
    risk: PermissionRisk;
    args?: Record<string, unknown>;
    ceilingMode: AccessMode;
    accessModeCap?: AccessMode;
  }): PersonalPermissionRule | undefined {
    if (!input.workspace?.trim()) return undefined;
    const modeAction = permissionActionWithCap(input.ceilingMode, input.accessModeCap, input.toolName, input.risk);
    // 宿主访问模式直接禁止的操作（例如 read-only 下的 write/command/outside），规则绝不可突破天花板。
    if (modeAction === "deny") return undefined;
    const wsKey = normalizePersonalWorkspaceKey(input.workspace);
    const list = this.load();
    for (const rule of list) {
      if (rule.workspaceKey !== wsKey || rule.toolName !== input.toolName) continue;
      if (COMMAND_TOOLS.has(input.toolName)) {
        if (!rule.commandPrefix) continue;
        if (commandMatchesSafePrefix(input.args?.command, rule.commandPrefix)) return { ...rule };
      } else {
        return { ...rule };
      }
    }
    return undefined;
  }
}
