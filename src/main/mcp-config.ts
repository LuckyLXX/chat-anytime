import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import stripJsonComments from "strip-json-comments";
import type { McpOAuthAdvanced } from "../shared/protocol.js";

export interface McpServerConfigEntry {
  command?: string;
  args?: string[];
  url?: string;
  auth?: "oauth";
  bearerTokenEnv?: string;
  env?: Record<string, string>;
  /**
   * HTTP 传输的额外请求头（与 Claude Code / Cursor 的 `.mcp.json` 同名字段一致，
   * 值明文落在配置文件里）。合并规则见 `httpRequestHeaders`：Bearer 环境变量存在时
   * 其 Authorization 覆盖这里的同名头，其余头原样带上。
   */
  headers?: Record<string, string>;
  /**
   * App-owned extension of the standard `.mcp.json` format. The native MCP
   * client skips disabled servers but still lists them (greyed out) in the
   * capability panel. Standard MCP clients ignore unknown fields, so this stays
   * interoperable with `.mcp.json` files authored by other tools.
   */
  disabled?: boolean;
  /**
   * 工具暴露方式（app-owned extension，与 Pi `McpServerConfig.exposure` 同名）：
   * - 缺省 / `"direct"`：工具连同完整 schema 声明给模型（与迁移前行为一致）；
   * - `"codemode"`：不声明、不列进 codemode 描述，只在 codemode 脚本里经
   *   `searchTools()` / `ALL_TOOLS` 发现并调用——前缀成本归零，且不需要任何
   *   「激活」动作，因此永远不会改动 tools 数组、不破坏前缀缓存。
   * `direct` 不落盘（缺省即 direct），保证存量 `.mcp.json` 一个字节不变。
   * 标准 MCP 客户端忽略未知字段，因此保持互操作。
   */
  exposure?: "direct" | "codemode";
  /**
   * OAuth 高级选项（字段同 Pi 的 `McpOAuthConfig`，预注册客户端等）。
   * 非标准字段：其他 MCP 客户端忽略它；仅我们的适配层读。
   */
  oauth?: McpOAuthAdvanced;
  /** 每请求超时（秒）；缺省 120。非标准字段（Pi 读 profile 的 timeout，由适配层写入）。 */
  timeout?: number;
}

export interface ConfiguredMcpServer {
  name: string;
  entry: McpServerConfigEntry;
  scope: "project" | "group" | "global";
}

/** 设置页编辑表单回填用的配置投影（明文，与配置文件内容一致）。 */
export interface McpServerConfigFields {
  scope: "project" | "group" | "global";
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  auth?: "none" | "oauth" | "bearer-env";
  bearerTokenEnv?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  oauth?: McpOAuthAdvanced;
  timeout?: number;
  /** 工具暴露方式：只有 `codemode` 会投影（`direct` 是缺省语义）。 */
  exposure?: "direct" | "codemode";
}

type JsonRecord = Record<string, unknown>;

function readConfig(filePath: string): JsonRecord {
  if (!existsSync(filePath)) return {};
  let parsed: unknown;
  try {
    // Windows PowerShell 5.1 重写文件会带 UTF-8 BOM，JSON.parse 会直接抛错；
    // 先剥 BOM 再解析（与 Pi 1.4.0 修 #11191 的口径一致）。
    const text = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    parsed = JSON.parse(stripJsonComments(text, { trailingCommas: true }));
  } catch (error) {
    throw new Error(`MCP 配置无法解析：${filePath}，请先修复 JSON 格式。${error instanceof Error ? ` ${error.message}` : ""}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`MCP 配置根节点必须是对象：${filePath}`);
  }
  return parsed as JsonRecord;
}

function readServers(config: JsonRecord): { key: "mcpServers" | "mcp-servers"; servers: Record<string, unknown> } {
  const key = config.mcpServers !== undefined ? "mcpServers" : config["mcp-servers"] !== undefined ? "mcp-servers" : "mcpServers";
  const value = config[key];
  if (value === undefined) return { key, servers: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`MCP 配置中的 ${key} 必须是对象`);
  }
  return { key, servers: { ...(value as Record<string, unknown>) } };
}

/** Project a config entry for the settings edit form (same transport rule as the client). */
export function mcpServerConfigFields(server: ConfiguredMcpServer): McpServerConfigFields {
  const entry = server.entry;
  const transport: "stdio" | "http" = entry.command ? "stdio" : "http";
  return {
    scope: server.scope,
    transport,
    ...(entry.command ? { command: entry.command } : {}),
    ...(entry.args && entry.args.length > 0 ? { args: [...entry.args] } : {}),
    ...(entry.url ? { url: entry.url } : {}),
    ...(transport === "http" ? { auth: entry.bearerTokenEnv ? "bearer-env" as const : entry.auth === "oauth" ? "oauth" as const : "none" as const } : {}),
    ...(entry.bearerTokenEnv ? { bearerTokenEnv: entry.bearerTokenEnv } : {}),
    ...(entry.env && Object.keys(entry.env).length > 0 ? { env: { ...entry.env } } : {}),
    ...(transport === "http" && entry.headers && Object.keys(entry.headers).length > 0 ? { headers: { ...entry.headers } } : {}),
    ...(entry.oauth && Object.keys(entry.oauth).length > 0 ? { oauth: { ...entry.oauth } } : {}),
    ...(entry.timeout !== undefined ? { timeout: entry.timeout } : {}),
    ...(entry.exposure === "codemode" ? { exposure: "codemode" as const } : {})
  };
}

/**
 * 这一组请求头是否自带 Authorization（名称大小写不敏感）。OAuth 控制器的
 * `supports()` 用它决定「要不要自动挂 provider」：用户手写了 Authorization 就是
 * 自己负责认证，不该被 OAuth 流程接管。
 */
export function hasAuthorizationHeader(headers: Record<string, string> | undefined): boolean {
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === "authorization");
}

/** Read one entry for form round-trips; missing/corrupt file or entry yields undefined. */
export function readMcpServerEntry(filePath: string, name: string): McpServerConfigEntry | undefined {
  try {
    const entry = readServers(readConfig(filePath)).servers[name];
    return isEntry(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

function writeConfig(filePath: string, config: JsonRecord): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

function isEntry(value: unknown): value is McpServerConfigEntry {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Merge global + optional group + optional project MCP configs; precedence: project > group > global. */
export function readConfiguredMcpServers(
  projectConfigPath: string | undefined,
  globalConfigPath: string,
  groupConfigPath?: string
): ConfiguredMcpServer[] {
  const merged = new Map<string, ConfiguredMcpServer>();
  try {
    const globalServers = readServers(readConfig(globalConfigPath)).servers;
    for (const [name, raw] of Object.entries(globalServers)) {
      if (isEntry(raw)) merged.set(name, { name, entry: raw, scope: "global" });
    }
  } catch {
    // A missing/corrupt global config should not block group/project servers.
  }
  if (groupConfigPath) {
    try {
      const groupServers = readServers(readConfig(groupConfigPath)).servers;
      for (const [name, raw] of Object.entries(groupServers)) {
        if (isEntry(raw)) merged.set(name, { name, entry: raw, scope: "group" });
      }
    } catch {
      // A missing/corrupt group config should not block project servers.
    }
  }
  if (projectConfigPath) {
    try {
      const projectServers = readServers(readConfig(projectConfigPath)).servers;
      for (const [name, raw] of Object.entries(projectServers)) {
        if (isEntry(raw)) merged.set(name, { name, entry: raw, scope: "project" });
      }
    } catch {
      // Likewise, a missing project config is normal (no `.mcp.json` yet).
    }
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function upsertMcpServerConfig(filePath: string, name: string, entry: McpServerConfigEntry): void {
  const config = readConfig(filePath);
  const { key, servers } = readServers(config);
  servers[name] = entry;
  config[key] = servers;
  if (key === "mcpServers") delete config["mcp-servers"];
  writeConfig(filePath, config);
}

export function removeMcpServerConfig(filePath: string, name: string): boolean {
  const config = readConfig(filePath);
  const { key, servers } = readServers(config);
  if (!(name in servers)) return false;
  delete servers[name];
  config[key] = servers;
  if (key === "mcpServers") delete config["mcp-servers"];
  writeConfig(filePath, config);
  return true;
}

export function setMcpServerDisabled(filePath: string, name: string, disabled: boolean): boolean {
  const config = readConfig(filePath);
  const { key, servers } = readServers(config);
  const entry = servers[name];
  if (!isEntry(entry)) return false;
  const next: McpServerConfigEntry = { ...entry };
  if (disabled) next.disabled = true;
  else delete next.disabled;
  servers[name] = next;
  config[key] = servers;
  if (key === "mcpServers") delete config["mcp-servers"];
  writeConfig(filePath, config);
  return true;
}
