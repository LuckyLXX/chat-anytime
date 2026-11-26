/**
 * Antigravity CLI（`agy`）接入的共享类型与配置归一化（三端共用，**不含任何 Node/Electron 依赖**）。
 *
 * 与 `shared/codex.ts` 同构：设置页渲染这张卡、protocol 描述 `antigravity.settings.save` /
 * `antigravity.connection.test` 的载荷与回执，而渲染端绝不能 import `src/main/runtime-antigravity.ts`
 * （那里连着 node:fs / child_process / ACP 客户端）。唯一归一化入口放在这里，
 * `settings.ts` 的 `migrateSettings` 与 `runtime-antigravity.ts` 共用同一实现。
 */

/** 全局 Antigravity CLI 配置（`settings.antigravity`）。 */
export interface AntigravityCliSettings {
  /** 总开关：未启用时团队与 delegate_agent 都不会派活给 Antigravity CLI，连接测试也只回「未启用」。 */
  enabled: boolean;
  /** 用户选择的绝对路径；缺省 = 自动探测 PATH 与常见官方安装位置（如 `%LOCALAPPDATA%\agy\bin\agy.exe`）。 */
  executable?: string;
  /**
   * 访问上限：`read-only` 默认。
   * `workspace-write` 还要同时满足会话当前访问模式（`read-only` 恒只读、`ask` 先拿本轮确认、
   * `workspace`/`full` 放行），且每条写/执行请求均经 ACP `session/request_permission` + `--sandbox` 守门。
   * 凭据由本机 `agy` CLI 自己管理，这里**不存任何凭据**。
   */
  access: "read-only" | "workspace-write";
  /** 可选默认模型 id（如 `gemini-4-neon` / `gemini-4-neon-high`；留空跟随本机 `agy` 默认）。 */
  model?: string;
}

export const DEFAULT_ANTIGRAVITY_CLI_SETTINGS: AntigravityCliSettings = {
  enabled: false,
  access: "read-only"
};

/**
 * 配置归一化：`undefined` = 没有这份配置（调用方保持缺省），对象 = 合法配置。
 * 未知字段一律丢弃；非法值退回默认（绝不让坏设置阻止应用启动）。
 */
export function normalizeAntigravityCliSettings(value: unknown): AntigravityCliSettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const enabled = record.enabled === true;
  const access = record.access === "workspace-write" ? "workspace-write" : "read-only";
  const executable = typeof record.executable === "string" && record.executable.trim()
    ? record.executable.trim()
    : undefined;
  const model = typeof record.model === "string" && record.model.trim()
    ? record.model.trim().slice(0, 128)
    : undefined;
  return {
    enabled,
    access,
    ...(executable ? { executable } : {}),
    ...(model ? { model } : {})
  };
}

/** 连接测试的结局档位：每个都对应一条「下一步能做什么」的中文提示。 */
export type AntigravityConnectionState =
  | "ok"
  | "not-enabled"
  | "missing-cli"
  | "auth-failed"
  | "incompatible"
  | "spawn-failed"
  | "handshake-failed";

/** 连接测试回执（initialize + 建会话后立即关闭；**不发 prompt、不跑模型、不写配置**）。 */
export interface AntigravityConnectionTestResult {
  ok: boolean;
  state: AntigravityConnectionState;
  message: string;
  executable?: string;
  version?: string;
  /** 本机 ACP 会话当前默认模型 id（如 `gemini-4-neon-high`）。 */
  currentModel?: string;
  /** 探测到的可用模型 id 列表（只留展示用的有限摘要）。 */
  availableModels?: string[];
  access: AntigravityCliSettings["access"];
}

/** 访问上限的中文标签（设置页与看板共用同一份）。 */
export function antigravityAccessLabel(access: AntigravityCliSettings["access"]): string {
  return access === "workspace-write" ? "当前工作区可写" : "只读";
}
