/**
 * 面板作品（Gallery kind = "panel"）的数据契约与纯逻辑。
 *
 * 作者视角的契约只有一条：面板 HTML **相对自己**取 `./__pidesktop_state.json`，
 * 就能拿到本机的会话执行状态（只读），并可用 POST + `{action:"show-main"}` 唤回主界面。
 * 相对路径是刻意的——作者不需要知道静态服务的端口与 token，页面放在工作区任何
 * 子目录里都能解析到同一个端点（见 browser-static-server 的虚拟端点拦截）。
 *
 * 与本模块的分工：类型在 `shared/protocol.ts`（它属于运行时协议），这里只放
 * 「端点名 + 白名单动作 + 三个纯函数」，让 main、utility 与单测共用同一份判定。
 */

import type { PanelSessionLive, ThinkingLevel, Todo } from "./protocol.js";
import { THINKING_LEVELS, normalizeThinkingLevel } from "./thinking-levels.js";

/**
 * 虚拟端点的**文件名**（不是完整路径）。
 *
 * 端点由 loopback 静态服务在 `stat` 之前拦截，与面板页面同源同 token，因此
 * `fetch("./__pidesktop_state.json")` 在任何挂载目录下都成立。取名带 `__pidesktop_`
 * 前缀是为了让「工作区里真恰好有个同名文件」的概率低到可以忽略；真撞上时端点优先，
 * 面板拿到的仍是状态 JSON（这是有意的取舍：面板的可用性比文件可达性重要）。
 */
export const PANEL_STATE_ENDPOINT = "__pidesktop_state.json";

/**
 * 数据量测页的**文件名**（平台自带、不是作品文件）。
 *
 * 「作品数据…」要看用量时，主进程在这个作品自己的 origin 上加载它（面板窗口开着就
 * 直接用它，否则开一个隐藏窗口），页内量 localStorage 逐键字节数与
 * `navigator.storage.estimate()`，再把结果交给主进程。之所以要一个**虚拟页**而不是
 * 作品自己的页面：量测不能依赖作品代码还能跑，作品改坏了也要能看到并清掉数据。
 * 取名同样带 `__pidesktop_` 前缀（撞名时端点优先，与状态端点同一取舍）。
 */
export const PANEL_MEASURE_PAGE = "__pidesktop_measure.html";

/** SSE 实时状态事件流端点（只读，替代 setInterval 轮询 state.json）。 */
export const PANEL_EVENTS_ENDPOINT = "__pidesktop_events";

/** 零 Key AI 推理桥接端点（POST，需授权 ai.complete 能力；支持 stream: true 返回 SSE）。 */
export const PANEL_AI_ENDPOINT = "__pidesktop_ai.json";

/** 向主会话派发/注入内容端点（POST，需授权 session.send 能力）。 */
export const PANEL_SESSION_ENDPOINT = "__pidesktop_session.json";

/** 长期记忆读写桥接端点（POST，需授权 memory.read / memory.write 能力）。 */
export const PANEL_MEMORY_ENDPOINT = "__pidesktop_memory.json";

/** AI 反向推送到面板的共享状态读取端点（GET，读取该面板收到的最新推送频道数据）。 */
export const PANEL_PUSH_ENDPOINT = "__pidesktop_push.json";

/** 平台自带零依赖 ES Module SDK（GET，方便面板直接 import { pidesktop } from "./__pidesktop_sdk.js"）。 */
export const PANEL_SDK_ENDPOINT = "__pidesktop_sdk.js";

/** AI 推理请求体上限（512 KB）、最大消息条数与工具定义上限。 */
export const PANEL_AI_MAX_BYTES = 512 * 1024;
export const PANEL_AI_MAX_MESSAGES = 60;
export const PANEL_AI_MAX_TOOLS = 32;
export const PANEL_AI_MAX_TOKENS_CAP = 16_384;

/** 会话派发请求体上限（32 KB）。 */
export const PANEL_SESSION_MAX_BYTES = 32 * 1024;
export const PANEL_SESSION_MAX_TEXT_CHARS = 16_000;

/** 记忆桥接请求体上限（64 KB）。 */
export const PANEL_MEMORY_MAX_BYTES = 64 * 1024;

/** 面板双向推送载荷上限（64 KB）与单面板最大频道数。 */
export const PANEL_PUSH_MAX_BYTES = 64 * 1024;
export const PANEL_PUSH_MAX_CHANNELS = 16;

export type PanelMemoryRequest =
  | {
    action: "search";
    query?: string;
    kind?: string;
    anchor?: string;
    scope?: "all" | "project" | "group" | "agent";
    pinnedOnly?: boolean;
    limit?: number;
  }
  | {
    action: "get";
    ids: string[];
  }
  | {
    action: "save";
    id?: string;
    kind?: string;
    title?: string;
    body?: string;
    evidence?: string;
    rejected?: string;
    anchors?: string[];
    keywords?: string[];
    pinned?: boolean;
    supersedes?: string;
    agentScoped?: boolean;
    force?: boolean;
  };

export interface PanelPushRecord {
  channel: string;
  data: unknown;
  summary?: string;
  pushedAt: number;
  seq: number;
}

export interface PanelPushSnapshot {
  appId: string;
  latest?: PanelPushRecord;
  channels: Record<string, PanelPushRecord>;
}

/** 面板 AI 工具声明（标准 JSON Schema，跨供应商统一走 pi-ai Tool Calling）。 */
export interface PanelAiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** 模型发起的一次工具调用。 */
export interface PanelAiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** 思考模型（如 Gemini/Anthropic）的签名字段，多轮工具回传时原样透传即可。 */
  thoughtSignature?: string;
}

export type PanelAiToolChoice = "auto" | "none";

export type PanelAiStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type PanelAiMessage =
  | {
    role: "user";
    content: string;
  }
  | {
    role: "assistant";
    content?: string;
    toolCalls?: PanelAiToolCall[];
    thinking?: string;
    thinkingSignature?: string;
  }
  | {
    role: "tool";
    toolCallId: string;
    toolName: string;
    content: string;
    isError?: boolean;
  };

export interface PanelAiRequest {
  messages: PanelAiMessage[];
  systemPrompt?: string;
  /** 可选：向模型声明可调用的工具列表（JSON Schema）。 */
  tools?: PanelAiTool[];
  /** 可选：工具选择策略（auto / none）。 */
  toolChoice?: PanelAiToolChoice;
  /** 可选指定模型（"provider/modelId" 或 "modelId"）；省略则按「作品默认 → 当前主会话/助手默认」回落。 */
  model?: string;
  /** 可选思考等级（off / minimal / low / medium / high / xhigh / max）；按目标模型支持范围自动钳位。 */
  thinkingLevel?: ThinkingLevel;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
}

export interface PanelAiModelInfo {
  /** 唯一模型引用（"provider/id"），可直接传给 ai.complete / ai.stream 的 model 字段。 */
  ref: string;
  provider: string;
  id: string;
  name: string;
  imageInput: boolean;
  reasoning: boolean;
  /** 该模型实际可选的思考等级（按 THINKING_LEVELS 顺序）。 */
  thinkingLevels: ThinkingLevel[];
}

export interface PanelAiModelsResponse {
  ok: true;
  /** 本作品默认模型（优先作品级默认，否则当前主会话/助手默认）。 */
  defaultModel?: string;
  /** 本作品默认思考等级（优先作品级默认，否则当前会话思考等级）。 */
  defaultThinkingLevel: ThinkingLevel;
  models: PanelAiModelInfo[];
}

export type PanelAiStreamEvent =
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; toolCall: PanelAiToolCall }
  | {
    type: "done";
    text: string;
    model: string;
    thinkingLevel?: ThinkingLevel;
    stopReason?: PanelAiStopReason;
    toolCalls?: PanelAiToolCall[];
    thinking?: string;
    thinkingSignature?: string;
    usage?: { input?: number; output?: number };
  }
  | { type: "error"; message: string };

/** 微应用向主输入框挂载的结构化上下文胶囊元数据（可选；兼容纯 text 派发）。 */
export interface PanelComposerCapsule {
  title: string;
  badge?: string;
  summary?: string;
  source?: string;
  workspace?: string;
}

/** 渲染端输入栏持有的微应用上下文胶囊条目。 */
export interface PanelContextCapsule {
  id: string;
  appId: string;
  appTitle: string;
  title: string;
  badge?: string;
  summary?: string;
  workspace?: string;
  text: string;
}

/** 消息气泡解析出的微应用上下文卡片。 */
export interface ParsedPanelContextMessage {
  contextBlock: string;
  capsules: Array<{ badge?: string; title: string; source?: string; summary?: string }>;
  note: string;
}

export interface PanelSessionDispatchRequest {
  text: string;
  /** insert（缺省，写入输入框等用户确认）/ send（直接提交发送）。 */
  mode: "insert" | "send";
  /** 可选：携带结构化胶囊元信息（渲染端会渲染为输入框上方可展开上下文胶囊）。 */
  capsule?: PanelComposerCapsule;
  /** true = 在作品所在工作区新建一个干净话题后再写入/发送。 */
  newSession?: boolean;
  /** 是否把主窗口唤回前台（缺省 true）。 */
  showMain?: boolean;
}

/** 端点允许的动作。**只有白名单里的动作能被执行**，其余一律 403。 */
export const PANEL_ACTIONS = ["show-main", "close", "toggle", "grow", "shrink", "reset-size", "resize"] as const;

export type PanelAction = (typeof PANEL_ACTIONS)[number];

/**
 * 端点的请求形状：简单动作只带名字，`resize` 额外带目标尺寸。
 *
 * 为什么需要 `resize`（2026-10-05 真机反馈）：宠物精灵只能按**整数倍**缩放
 * （每个源像素占整数个设备像素，否则像素风会糊），而按比例 grow/shrink 改的是
 * 窗口、页面再四舍五入到最近档位——于是「窗口先变小、猫还得再缩一次才跟上」，
 * 中间还夹着一个字号没跟上的拥挤态。现在改成**窗口尺寸跟着猫的档位走**：页面算
 * 好目标档位对应的窗口尺寸，一次性请求 `resize`，两边同时变。
 */
export type PanelRequest = { action: Exclude<PanelAction, "resize"> } | { action: "resize"; width: number; height: number };

/** 请求体体积上限：端点只接受一个短动作，超过即拒绝（避免被当成上传通道）。 */
export const PANEL_ACTION_MAX_BYTES = 4096;

/** 面板展示的 todo 上限：面板是概览不是任务面板，超过只截断。 */
export const PANEL_TODO_LIMIT = 50;

/**
 * 解析 POST body 里的请求（纯函数）。非法输入一律 undefined（调用方回 403），
 * 不做「猜一个默认动作」这种兜底——一个能被随便猜出动作的写入口不值得存在。
 * `resize` 必须带合法的正数宽高（缺参数就当非法，不退回某个缺省尺寸）。
 */
export function parsePanelRequest(body: unknown): PanelRequest | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const raw = record.action;
  if (typeof raw !== "string") return undefined;
  const action = raw.trim();
  if (!(PANEL_ACTIONS as readonly string[]).includes(action)) return undefined;
  if (action === "resize") {
    const width = positiveNumber(record.width);
    const height = positiveNumber(record.height);
    if (width === undefined || height === undefined) return undefined;
    return { action: "resize", width, height };
  }
  return { action: action as Exclude<PanelAction, "resize"> };
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

/**
 * 请求路径是否命中虚拟端点。
 *
 * `rel` 是静态服务解出的挂载相对路径（以 `/` 开头，可能带任意层子目录）。
 * 只按**最后一段**精确匹配，所以同名前缀的文件（`__pidesktop_state.json.bak`）
 * 不会被误判成端点。
 */
export function isPanelStatePath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_STATE_ENDPOINT);
}

/** 请求路径是否命中数据量测页（同样只看最后一段）。 */
export function isPanelMeasurePath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_MEASURE_PAGE);
}

export function isPanelEventsPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_EVENTS_ENDPOINT);
}

export function isPanelAiPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_AI_ENDPOINT);
}

export function isPanelSessionPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_SESSION_ENDPOINT);
}

export function isPanelMemoryPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_MEMORY_ENDPOINT);
}

export function isPanelPushPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_PUSH_ENDPOINT);
}

export function isPanelSdkPath(rel: string): boolean {
  return matchesLastSegment(rel, PANEL_SDK_ENDPOINT);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const TOOL_NAME_RE = /^[a-zA-Z0-9_.:-]{1,64}$/u;

function parsePanelAiToolCalls(raw: unknown): { ok: true; toolCalls: PanelAiToolCall[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: "assistant.toolCalls 必须是数组" };
  if (raw.length > PANEL_AI_MAX_TOOLS) {
    return { ok: false, message: `单条 assistant 消息的 toolCalls 不能超过 ${PANEL_AI_MAX_TOOLS} 个` };
  }
  const toolCalls: PanelAiToolCall[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) return { ok: false, message: "每条 toolCall 必须是对象" };
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!id) return { ok: false, message: "toolCall.id 必须是非空字符串" };
    if (!TOOL_NAME_RE.test(name)) return { ok: false, message: `toolCall.name 非法：${name || "(空)"}` };
    let args: Record<string, unknown>;
    if (item.arguments === undefined) {
      args = {};
    } else if (isPlainRecord(item.arguments)) {
      args = item.arguments;
    } else if (typeof item.arguments === "string") {
      try {
        const parsed = JSON.parse(item.arguments) as unknown;
        if (!isPlainRecord(parsed)) return { ok: false, message: `toolCall(${name}).arguments 必须是 JSON 对象` };
        args = parsed;
      } catch {
        return { ok: false, message: `toolCall(${name}).arguments 不是合法的 JSON 对象` };
      }
    } else {
      return { ok: false, message: `toolCall(${name}).arguments 必须是对象` };
    }
    const thoughtSignature = typeof item.thoughtSignature === "string" && item.thoughtSignature ? item.thoughtSignature : undefined;
    toolCalls.push({ id, name, arguments: args, ...(thoughtSignature ? { thoughtSignature } : {}) });
  }
  return { ok: true, toolCalls };
}

function parsePanelAiTools(raw: unknown): { ok: true; tools: PanelAiTool[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: "tools 必须是数组" };
  if (raw.length > PANEL_AI_MAX_TOOLS) {
    return { ok: false, message: `tools 数量不能超过 ${PANEL_AI_MAX_TOOLS} 个` };
  }
  const seen = new Set<string>();
  const tools: PanelAiTool[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) return { ok: false, message: "每个 tool 必须是对象" };
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!TOOL_NAME_RE.test(name)) {
      return { ok: false, message: `tool.name 非法（仅允许字母/数字/_.-: 且 ≤64 字符）：${name || "(空)"}` };
    }
    if (seen.has(name)) return { ok: false, message: `tools 中存在重复的工具名：${name}` };
    seen.add(name);
    const description = typeof item.description === "string" ? item.description.trim() : "";
    if (!description) return { ok: false, message: `tool(${name}).description 必须是非空字符串` };
    const parameters = item.parameters === undefined
      ? { type: "object", properties: {} }
      : isPlainRecord(item.parameters)
        ? item.parameters
        : undefined;
    if (!parameters) return { ok: false, message: `tool(${name}).parameters 必须是 JSON Schema 对象` };
    tools.push({ name, description, parameters });
  }
  return { ok: true, tools };
}

/** 解析 AI 推理请求（纯函数；非法返回可读错误而不是静默猜测）。 */
export function parsePanelAiRequest(body: unknown): { ok: true; request: PanelAiRequest } | { ok: false; message: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const record = body as Record<string, unknown>;
  let messages: PanelAiMessage[] = [];
  if (typeof record.prompt === "string" && record.prompt.trim()) {
    messages = [{ role: "user", content: record.prompt }];
  } else if (Array.isArray(record.messages)) {
    if (record.messages.length === 0) return { ok: false, message: "messages 不能为空" };
    if (record.messages.length > PANEL_AI_MAX_MESSAGES) {
      return { ok: false, message: `messages 数量不能超过 ${PANEL_AI_MAX_MESSAGES} 条` };
    }
    for (const item of record.messages) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return { ok: false, message: "每条 message 必须是对象" };
      }
      const msg = item as Record<string, unknown>;
      const rawRole = typeof msg.role === "string" ? msg.role.trim() : "";
      if (rawRole === "user") {
        if (typeof msg.content !== "string" || !msg.content.trim()) {
          return { ok: false, message: "user message.content 必须是非空字符串" };
        }
        messages.push({ role: "user", content: msg.content });
        continue;
      }
      if (rawRole === "assistant") {
        const content = typeof msg.content === "string" ? msg.content : undefined;
        let toolCalls: PanelAiToolCall[] | undefined;
        if (msg.toolCalls !== undefined) {
          const parsedCalls = parsePanelAiToolCalls(msg.toolCalls);
          if (!parsedCalls.ok) return parsedCalls;
          if (parsedCalls.toolCalls.length > 0) toolCalls = parsedCalls.toolCalls;
        }
        const thinking = typeof msg.thinking === "string" && msg.thinking ? msg.thinking : undefined;
        const thinkingSignature = typeof msg.thinkingSignature === "string" && msg.thinkingSignature ? msg.thinkingSignature : undefined;
        if ((!content || !content.trim()) && (!toolCalls || toolCalls.length === 0)) {
          return { ok: false, message: "assistant 消息必须包含非空 content 或 toolCalls" };
        }
        messages.push({
          role: "assistant",
          ...(content && content.trim() ? { content } : {}),
          ...(toolCalls ? { toolCalls } : {}),
          ...(thinking ? { thinking } : {}),
          ...(thinkingSignature ? { thinkingSignature } : {})
        });
        continue;
      }
      if (rawRole === "tool" || rawRole === "toolResult") {
        const toolCallId = typeof msg.toolCallId === "string" ? msg.toolCallId.trim() : "";
        const toolName = typeof msg.toolName === "string" ? msg.toolName.trim() : "";
        if (!toolCallId) return { ok: false, message: "tool 消息必须提供非空 toolCallId" };
        if (!TOOL_NAME_RE.test(toolName)) return { ok: false, message: `tool 消息的 toolName 非法：${toolName || "(空)"}` };
        const content = typeof msg.content === "string"
          ? msg.content
          : msg.content !== undefined
            ? JSON.stringify(msg.content)
            : "";
        messages.push({
          role: "tool",
          toolCallId,
          toolName,
          content,
          ...(msg.isError === true ? { isError: true } : {})
        });
        continue;
      }
      return { ok: false, message: "message.role 必须是 user、assistant 或 tool" };
    }
  } else {
    return { ok: false, message: "请提供 prompt（字符串）或 messages（非空数组）" };
  }
  const request: PanelAiRequest = { messages };
  if (typeof record.systemPrompt === "string" && record.systemPrompt.trim()) {
    request.systemPrompt = record.systemPrompt.trim();
  }
  if (record.tools !== undefined) {
    const parsedTools = parsePanelAiTools(record.tools);
    if (!parsedTools.ok) return parsedTools;
    if (parsedTools.tools.length > 0) request.tools = parsedTools.tools;
  }
  if (record.toolChoice !== undefined && record.toolChoice !== null && record.toolChoice !== "") {
    const choice = typeof record.toolChoice === "string" ? record.toolChoice.trim() : "";
    if (choice !== "auto" && choice !== "none") {
      return { ok: false, message: "toolChoice 必须是 auto 或 none" };
    }
    request.toolChoice = choice;
  }
  if (typeof record.model === "string" && record.model.trim()) {
    request.model = record.model.trim();
  }
  const rawThinking = record.thinkingLevel !== undefined ? record.thinkingLevel : record.reasoning;
  if (rawThinking !== undefined && rawThinking !== null && rawThinking !== "") {
    const normalized = normalizeThinkingLevel(typeof rawThinking === "string" ? rawThinking.trim().toLowerCase() : rawThinking);
    if (!normalized) {
      return { ok: false, message: `thinkingLevel 必须是 ${THINKING_LEVELS.join(" / ")} 之一` };
    }
    request.thinkingLevel = normalized;
  }
  if (typeof record.temperature === "number" && Number.isFinite(record.temperature)) {
    request.temperature = Math.min(2, Math.max(0, record.temperature));
  }
  if (typeof record.maxTokens === "number" && Number.isFinite(record.maxTokens) && record.maxTokens > 0) {
    request.maxTokens = Math.min(PANEL_AI_MAX_TOKENS_CAP, Math.round(record.maxTokens));
  }
  if (record.stream === true) request.stream = true;
  return { ok: true, request };
}

/** 解析会话派发请求（纯函数）。 */
export function parsePanelSessionDispatchRequest(body: unknown): { ok: true; request: PanelSessionDispatchRequest } | { ok: false; message: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const record = body as Record<string, unknown>;
  const text = typeof record.text === "string" ? record.text.trim() : "";
  if (!text) return { ok: false, message: "text 不能为空" };
  if (text.length > PANEL_SESSION_MAX_TEXT_CHARS) {
    return { ok: false, message: `text 长度不能超过 ${PANEL_SESSION_MAX_TEXT_CHARS} 字符` };
  }
  const mode = record.mode === "send" ? "send" : "insert";
  const request: PanelSessionDispatchRequest = { text, mode };
  if (isPlainRecord(record.capsule)) {
    const rawTitle = typeof record.capsule.title === "string" ? record.capsule.title.trim() : "";
    if (rawTitle) {
      const capsule: PanelComposerCapsule = { title: rawTitle.slice(0, 120) };
      if (typeof record.capsule.badge === "string" && record.capsule.badge.trim()) {
        capsule.badge = record.capsule.badge.trim().slice(0, 24);
      }
      if (typeof record.capsule.summary === "string" && record.capsule.summary.trim()) {
        capsule.summary = record.capsule.summary.trim().slice(0, 240);
      }
      if (typeof record.capsule.source === "string" && record.capsule.source.trim()) {
        capsule.source = record.capsule.source.trim().slice(0, 80);
      }
      if (typeof record.capsule.workspace === "string" && record.capsule.workspace.trim()) {
        capsule.workspace = record.capsule.workspace.trim().slice(0, 260);
      }
      request.capsule = capsule;
    }
  }
  if (record.newSession === true) request.newSession = true;
  if (record.showMain === false) request.showMain = false;
  return { ok: true, request };
}

/** 将微应用上下文胶囊数组与用户需求正文拼成结构化发送文本（供气泡折叠解析）。 */
export function composePanelContextSubmission(capsules: readonly PanelContextCapsule[], userNote?: string): string {
  const cleanNote = userNote?.trim() ?? "";
  if (capsules.length === 0) return cleanNote;
  const blocks = capsules.map((cap, idx) => {
    const headerParts = [
      `#${idx + 1}`,
      cap.badge ? `[${cap.badge}]` : "",
      cap.title,
      cap.appTitle ? `（来源：${cap.appTitle}）` : ""
    ].filter(Boolean);
    const lines = [headerParts.join(" ")];
    if (cap.summary) lines.push(`摘要：${cap.summary}`);
    if (cap.workspace) lines.push(`工作区：${cap.workspace}`);
    lines.push(cap.text.trim());
    return lines.join("\n");
  });
  const contextBlock = `【微应用上下文】\n${blocks.join("\n---\n")}`;
  if (!cleanNote) return `${contextBlock}\n\n请结合以上微应用上下文帮我排查或处理。`;
  return `${contextBlock}\n\n${cleanNote}`;
}

/** 解析以 `【微应用上下文】\n` 开头的消息，拆出胶囊摘要与用户正文，供聊天用户气泡折叠渲染。 */
export function parsePanelContextMessage(text: string): ParsedPanelContextMessage | undefined {
  const normalized = text.replace(/\r\n/gu, "\n").trim();
  if (!normalized.startsWith("【微应用上下文】\n")) return undefined;
  const splitIndex = normalized.indexOf("\n\n");
  const contextBlock = splitIndex >= 0 ? normalized.slice(0, splitIndex).trim() : normalized;
  const note = splitIndex >= 0 ? normalized.slice(splitIndex + 2).trim() : "";
  const body = contextBlock.slice("【微应用上下文】\n".length);
  const rawChunks = body.split("\n---\n").map((chunk) => chunk.trim()).filter(Boolean);
  const capsules = rawChunks.map((chunk) => {
    const lines = chunk.split("\n");
    let header = (lines[0] ?? "").trim().replace(/^#\d+\s+/u, "");
    let source: string | undefined;
    const sourceMatch = /（来源：([^）]+)）$/u.exec(header);
    if (sourceMatch) {
      source = sourceMatch[1]!.trim();
      header = header.slice(0, sourceMatch.index).trim();
    }
    let badge: string | undefined;
    const badgeMatch = /^\[([^\]]+)\]\s+/u.exec(header);
    if (badgeMatch) {
      badge = badgeMatch[1]!.trim();
      header = header.slice(badgeMatch[0].length).trim();
    }
    let summary: string | undefined;
    for (const line of lines.slice(1)) {
      if (line.startsWith("摘要：")) {
        summary = line.slice(3).trim() || undefined;
        break;
      }
    }
    return {
      ...(badge ? { badge } : {}),
      title: header || source || "微应用上下文",
      ...(source ? { source } : {}),
      ...(summary ? { summary } : {})
    };
  });
  return { contextBlock, capsules, note };
}

/** 解析长期记忆桥接请求（search / get / save；纯函数）。 */
export function parsePanelMemoryRequest(body: unknown): { ok: true; request: PanelMemoryRequest } | { ok: false; message: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const record = body as Record<string, unknown>;
  const action = typeof record.action === "string" ? record.action.trim() : "";
  if (action === "search") {
    const req: Extract<PanelMemoryRequest, { action: "search" }> = { action: "search" };
    if (typeof record.query === "string" && record.query.trim()) req.query = record.query.trim();
    if (typeof record.kind === "string" && record.kind.trim()) req.kind = record.kind.trim().toLowerCase();
    if (typeof record.anchor === "string" && record.anchor.trim()) req.anchor = record.anchor.trim();
    if (record.scope === "all" || record.scope === "project" || record.scope === "agent") req.scope = record.scope;
    if (record.pinnedOnly === true) req.pinnedOnly = true;
    if (typeof record.limit === "number" && Number.isFinite(record.limit) && record.limit > 0) {
      req.limit = Math.min(20, Math.max(1, Math.round(record.limit)));
    }
    return { ok: true, request: req };
  }
  if (action === "get") {
    if (!Array.isArray(record.ids)) return { ok: false, message: "ids 必须是字符串数组" };
    const ids = record.ids
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 10);
    if (ids.length === 0) return { ok: false, message: "ids 不能为空" };
    return { ok: true, request: { action: "get", ids } };
  }
  if (action === "save") {
    const req: Extract<PanelMemoryRequest, { action: "save" }> = { action: "save" };
    if (typeof record.id === "string" && record.id.trim()) req.id = record.id.trim();
    if (typeof record.kind === "string" && record.kind.trim()) req.kind = record.kind.trim().toLowerCase();
    if (typeof record.title === "string") req.title = record.title;
    if (typeof record.body === "string") req.body = record.body;
    if (typeof record.evidence === "string") req.evidence = record.evidence;
    if (typeof record.rejected === "string") req.rejected = record.rejected;
    if (Array.isArray(record.anchors)) req.anchors = record.anchors.filter((item): item is string => typeof item === "string").map((s) => s.trim()).filter(Boolean).slice(0, 8);
    if (Array.isArray(record.keywords)) req.keywords = record.keywords.filter((item): item is string => typeof item === "string").map((s) => s.trim()).filter(Boolean).slice(0, 10);
    if (typeof record.pinned === "boolean") req.pinned = record.pinned;
    if (typeof record.supersedes === "string" && record.supersedes.trim()) req.supersedes = record.supersedes.trim();
    if (record.agentScoped === true || record.agent_scoped === true) req.agentScoped = true;
    if (record.force === true) req.force = true;
    if (!req.id && (!req.title?.trim() || !req.body?.trim() || !req.evidence?.trim())) {
      return { ok: false, message: "新增记忆必须提供 title、body 与 evidence（或传 id 执行局部更新）" };
    }
    return { ok: true, request: req };
  }
  return { ok: false, message: "action 必须是 search / get / save 之一" };
}

/**
 * 面板零依赖 ES Module SDK（由虚拟路径 `./__pidesktop_sdk.js` 原样提供）。
 * 面板页只需 `import { pidesktop } from "./__pidesktop_sdk.js"` 即可访问状态、事件流、
 * 零 Key AI 推理与主会话派发，无需自己手写 SSE 解析或记住端点路径。
 */
export const PANEL_SDK_SOURCE = `// PiDesktop Panel Host SDK (served virtually at ./__pidesktop_sdk.js)
async function readError(response) {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.error === "string") return parsed.error;
  } catch {}
  return text || ("HTTP " + response.status);
}

export const pidesktop = {
  async getState() {
    const res = await fetch("./${PANEL_STATE_ENDPOINT}", { cache: "no-store" });
    if (!res.ok) throw new Error(await readError(res));
    return res.json();
  },
  async action(action, extra) {
    const res = await fetch("./${PANEL_STATE_ENDPOINT}", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...(extra || {}) })
    });
    if (!res.ok) throw new Error(await readError(res));
    return res.json();
  },
  onState(listener) {
    const source = new EventSource("./${PANEL_EVENTS_ENDPOINT}");
    const handler = (event) => {
      try { listener(JSON.parse(event.data)); } catch {}
    };
    source.addEventListener("state", handler);
    return () => {
      source.removeEventListener("state", handler);
      source.close();
    };
  },
  onPush(listener, channel) {
    const source = new EventSource("./${PANEL_EVENTS_ENDPOINT}");
    const handler = (event) => {
      try {
        const record = JSON.parse(event.data);
        if (!channel || record.channel === channel) listener(record);
      } catch {}
    };
    source.addEventListener("push", handler);
    return () => {
      source.removeEventListener("push", handler);
      source.close();
    };
  },
  async getPushedState() {
    const res = await fetch("./${PANEL_PUSH_ENDPOINT}", { cache: "no-store" });
    if (!res.ok) throw new Error(await readError(res));
    return res.json();
  },
  memory: {
    async search(input) {
      const res = await fetch("./${PANEL_MEMORY_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", ...(input || {}) })
      });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    async get(ids) {
      const res = await fetch("./${PANEL_MEMORY_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "get", ids })
      });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    async save(input) {
      const res = await fetch("./${PANEL_MEMORY_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", ...(input || {}) })
      });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    }
  },
  ai: {
    async models() {
      const res = await fetch("./${PANEL_AI_ENDPOINT}", { cache: "no-store" });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    async complete(input) {
      const { signal, ...body } = input || {};
      const res = await fetch("./${PANEL_AI_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, stream: false }),
        signal
      });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    async stream(input) {
      const { signal, onDelta, onThinking, onToolCall, ...body } = input || {};
      const res = await fetch("./${PANEL_AI_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, stream: true }),
        signal
      });
      if (!res.ok) throw new Error(await readError(res));
      if (!res.body) throw new Error("响应不支持流式读取");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalResult = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\\n\\n")) !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLines = block.split("\\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
          if (dataLines.length === 0) continue;
          const payload = JSON.parse(dataLines.join("\\n"));
          if (payload.type === "delta" && onDelta) onDelta(payload.text || "");
          else if (payload.type === "thinking" && onThinking) onThinking(payload.text || "");
          else if (payload.type === "tool_call" && onToolCall && payload.toolCall) onToolCall(payload.toolCall);
          else if (payload.type === "done") finalResult = payload;
          else if (payload.type === "error") throw new Error(payload.message || "AI 调用失败");
        }
      }
      if (!finalResult) throw new Error("AI 流式响应提前结束");
      return finalResult;
    },
    async runTools(input) {
      const {
        prompt,
        messages: initialMessages,
        tools = [],
        handlers = {},
        maxSteps = 8,
        signal,
        onDelta,
        onThinking,
        onToolCall,
        onToolResult,
        ...rest
      } = input || {};
      const history = Array.isArray(initialMessages)
        ? initialMessages.map((item) => ({ ...item }))
        : typeof prompt === "string" && prompt.trim()
          ? [{ role: "user", content: prompt }]
          : [];
      if (history.length === 0) throw new Error("runTools 需要提供 prompt 或非空 messages");
      const limit = Math.max(1, Math.min(20, Number(maxSteps) || 8));
      let steps = 0;
      let lastResult = null;
      const allToolCalls = [];
      while (steps < limit) {
        steps += 1;
        lastResult = await this.stream({
          ...rest,
          messages: history,
          tools,
          signal,
          onDelta,
          onThinking,
          onToolCall
        });
        const calls = Array.isArray(lastResult.toolCalls) ? lastResult.toolCalls : [];
        const assistantMsg = {
          role: "assistant",
          ...(lastResult.text ? { content: lastResult.text } : {}),
          ...(calls.length > 0 ? { toolCalls: calls } : {}),
          ...(lastResult.thinking ? { thinking: lastResult.thinking } : {}),
          ...(lastResult.thinkingSignature ? { thinkingSignature: lastResult.thinkingSignature } : {})
        };
        if (assistantMsg.content || assistantMsg.toolCalls) history.push(assistantMsg);
        if (calls.length === 0) break;
        for (const call of calls) {
          allToolCalls.push(call);
          const fn = handlers[call.name];
          let content = "";
          let isError = false;
          if (typeof fn !== "function") {
            content = "未注册工具处理函数：" + call.name;
            isError = true;
          } else {
            try {
              const out = await fn(call.arguments || {}, call);
              content = typeof out === "string" ? out : JSON.stringify(out ?? null);
            } catch (err) {
              content = err && err.message ? String(err.message) : String(err);
              isError = true;
            }
          }
          const toolMsg = {
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content,
            ...(isError ? { isError: true } : {})
          };
          history.push(toolMsg);
          if (onToolResult) onToolResult({ toolCall: call, content, isError });
        }
      }
      return {
        ...(lastResult || { text: "", model: "" }),
        messages: history,
        steps,
        toolCalls: allToolCalls
      };
    }
  },
  workspace: {
    async current() {
      const state = await pidesktop.getState();
      const wsPath = (state && state.app && typeof state.app.workspace === "string") ? state.app.workspace : "";
      const parts = wsPath.split(/[\\\\/]/).filter(Boolean);
      return {
        path: wsPath,
        name: parts.length > 0 ? parts[parts.length - 1] : "",
        activeSessionId: (state && typeof state.activeSessionId === "string") ? state.activeSessionId : "",
        state
      };
    },
    onChange(listener) {
      let lastPath = undefined;
      return pidesktop.onState((state) => {
        const wsPath = (state && state.app && typeof state.app.workspace === "string") ? state.app.workspace : "";
        if (wsPath === lastPath) return;
        lastPath = wsPath;
        const parts = wsPath.split(/[\\\\/]/).filter(Boolean);
        listener({
          path: wsPath,
          name: parts.length > 0 ? parts[parts.length - 1] : "",
          activeSessionId: (state && typeof state.activeSessionId === "string") ? state.activeSessionId : "",
          state
        });
      });
    }
  },
  composer: {
    async insert(input) {
      const payload = typeof input === "string" ? { text: input } : (input || {});
      const { send, title, badge, summary, source, workspace, ...rest } = payload;
      const capsule = (title || badge || summary)
        ? {
            title: title || summary || badge || "微应用上下文",
            ...(badge ? { badge } : {}),
            ...(summary ? { summary } : {}),
            ...(source ? { source } : {}),
            ...(workspace ? { workspace } : {})
          }
        : undefined;
      return pidesktop.session.send({
        ...rest,
        mode: send ? "send" : "insert",
        ...(capsule ? { capsule } : {})
      });
    }
  },
  session: {
    async send(input) {
      const res = await fetch("./${PANEL_SESSION_ENDPOINT}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input || {})
      });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    }
  }
};
`;

function matchesLastSegment(rel: string, name: string): boolean {
  const normalized = rel.startsWith("/") ? rel : `/${rel}`;
  return normalized === `/${name}` || normalized.endsWith(`/${name}`);
}

/** todo 进度汇总（面板进度条与计数）。 */
export function summarizeTodos(todos: readonly Todo[]): PanelSessionLive["todoSummary"] {
  let completed = 0;
  let inProgress = 0;
  for (const todo of todos) {
    if (todo.status === "completed") completed += 1;
    else if (todo.status === "in_progress") inProgress += 1;
  }
  return { total: todos.length, completed, inProgress };
}

/**
 * 面板入口的扩展名白名单：面板是一个**网页**，不是任意文件。
 * 与缩略图资格（galleryThumbEligible）同一个正则口径，故意重复一处是有主的：
 * 这里拦的是「开一个窗口」，那里决定的是「要不要截图」。
 */
export function isPanelEntryFile(filePath: string): boolean {
  return /\.(?:html?|svg)$/iu.test(filePath);
}

/**
 * 面板页面的开发提示（拼进「继续开发」的注入文本）：把数据接口与窗口形态写清楚，
 * 否则下一次接手改面板的模型只能靠猜。
 */
export function panelDevHint(): string {
  return [
    `面板型作品：入口网页会被开成独立小窗口（脱离主界面存活）。数据接口：相对自己 fetch("./${PANEL_STATE_ENDPOINT}") 得到只读状态 JSON（含 sessions/live/todos：正在跑的会话、状态、当前工具、todo 进度）；POST 同一地址的动作白名单：{"action":"show-main"} 唤回主界面、{"action":"close"} 关闭本窗口、{"action":"toggle"} 切换贴边抽屉两态（仅抽屉）、{"action":"grow"}/{"action":"shrink"}/{"action":"reset-size"}/{"action":"resize","width":N,"height":N} 桌宠窗口调大小（仅桌宠：主进程按底部中心锚点 setBounds 并记住结果）。**桌宠建议用 resize 精确设尺寸**：精灵只能按整数倍缩放，按比例 grow/shrink 会出现「窗口先变、猫后跟上」的错位；页面自己算出目标档位对应的窗口尺寸再一次请求 resize，两边同时变。`,
    `**面板数据的持久化（2026-10-10 起）：直接把数据存 localStorage / IndexedDB 即可。**面板页跑在由作品 id 决定的固定 origin（pidesktop-file://w-<作品>，**没有端口**）上，所以 localStorage / IndexedDB 跨启动保留、按作品互相隔离。不要自建「跨启动保险库」（隐藏 iframe 走自定义协议、node 本地服务、把数据塞进 sessionStorage 那类绕法）——那是旧「随机端口 origin 每次换锁」时代的弥补手段，现在只会多一层会坏的中间层。用户可在作品墙卡片的「数据…」看到用量并清空；作品被删除时平台会一并清掉它的数据。注意：在内置浏览器里预览同一个面板时那是另一个 origin（http + 随机端口），看到的是**另一份开发用存储**，不能当作「面板数据丢了」的证据。`,
    `窗口形态（panel.mode）：缺省 "window"（系统边框窗口）；"pet" 桌宠 = 透明无边框固定尺寸，页面须 body 背景透明自绘形状，页面自带关闭钮 POST close；"drawer" 贴边抽屉 = 停靠 edge（left/right/top/bottom，缺省 right），窗口在窄把手与完整面板两态切换，页面监听 resize 按窗口尺寸自适应渲染两态，点把手 POST toggle。`,
    `拖动可分两层：整窗拖动区用 CSS -webkit-app-region: drag（该区域**收不到鼠标事件**，右键菜单/点击必须放在 no-drag 元素上）；交互元素上标 no-drag，否则点不到。`,
    `面板里可以直接 fetch 外部 http(s) API（包括没有 CORS 的自建/中转模型服务）：跨域由平台在主进程统一处理，不要自己搭本地代理。`,
    `平台底座能力（可直接 import { pidesktop } from "./${PANEL_SDK_ENDPOINT}"，或直接 fetch 虚拟端点）：① 实时状态、工作区联动与反向推送：pidesktop.workspace.current() / onChange()（切换项目自动联动）、EventSource("./${PANEL_EVENTS_ENDPOINT}")（监听 "state" 与 "push"）、GET "./${PANEL_PUSH_ENDPOINT}"；② 零 Key AI 推理与原生工具调用 GET/POST "./${PANEL_AI_ENDPOINT}"（需 capabilities:["ai.complete"]）；③ 向主会话派发/挂上下文胶囊：pidesktop.composer.insert({ title, badge, summary, text }) 或 POST "./${PANEL_SESSION_ENDPOINT}"（需 capabilities:["session.send"]）；④ 读写长期记忆 POST "./${PANEL_MEMORY_ENDPOINT}"（需 capabilities:["memory.read"] / ["memory.write"]）。窗口型面板默认停靠右侧预览栏并可弹出独立窗口，请做好窄宽（≤680px）响应式适配。`
  ].join("\n");
}
