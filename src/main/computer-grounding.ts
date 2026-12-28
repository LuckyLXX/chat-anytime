import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { DesktopHelperOutcome } from "./computer-worker.js";
import type { VisionImage, VisionModelCaller } from "./vision.js";

/**
 * M3-3 Grounding VLM 视觉坐标路由 + 共享 UIA/OCR 树解析器。
 *
 * 三级定位瀑布：
 * 1. Tier 1 — UIA CacheRequest（10–30ms，0 视觉费用，直接拿 `@cN`）；
 * 2. Tier 2 — Windows 原生离线 WinRT OCR（40–80ms，0 视觉费用，拿 `@cN`）；
 * 3. Tier 3 — Grounding VLM（按需：复用设置页已配置的多模态视觉模型或当前支持识图的会话模型，
 *    将目标窗口 WGC 截图 + 自然语言描述转为 `0..999` 归一化中心坐标）。
 */

export interface ParsedObserveItem {
  ref: string;
  role: string;
  name: string;
  value?: string;
  patterns: string[];
  x?: number;
  y?: number;
  source: "uia" | "ocr";
  raw: string;
}

const OBSERVE_LINE_RE = /\[(@c\d+)\]\s+(\S+)(?:\s+"((?:\\.|[^"\\])*)")?(.*)$/u;
const AT_POINT_RE = /@\((\d+)\s*,\s*(\d+)\)/u;
const VALUE_RE = /\bval="((?:\\.|[^"\\])*)"/u;
const PATTERNS_RE = /\[([A-Za-z0-9_,| ]+)\]/u;

function unescapeQuoted(text: string): string {
  return text.replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
}

/** 将 `desktop-helper` 输出的紧凑 UIA/OCR 树文本解析为结构化节点数组（供 Grounding 与 REPL 共用）。 */
export function parseObserveItems(tree: string): ParsedObserveItem[] {
  if (!tree) return [];
  const items: ParsedObserveItem[] = [];
  for (const rawLine of tree.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = OBSERVE_LINE_RE.exec(line);
    if (!match) continue;
    const ref = match[1]!;
    const role = match[2]!;
    const name = match[3] ? unescapeQuoted(match[3]) : "";
    const rest = match[4] ?? "";
    const pt = AT_POINT_RE.exec(rest);
    const val = VALUE_RE.exec(rest);
    const pat = PATTERNS_RE.exec(rest);
    const patterns = pat
      ? pat[1]!.split(/[,|]/u).map((p) => p.trim()).filter(Boolean)
      : [];
    items.push({
      ref,
      role,
      name,
      ...(val ? { value: unescapeQuoted(val[1]!) } : {}),
      patterns,
      ...(pt ? { x: Number(pt[1]), y: Number(pt[2]) } : {}),
      source: role.toLowerCase() === "ocrtext" ? "ocr" : "uia",
      raw: line
    });
  }
  return items;
}

export interface GroundingOutcome {
  found: boolean;
  x?: number;
  y?: number;
  confidence?: number;
  reason?: string;
  model?: string;
}

export interface CascadeLocateResult {
  tier: "uia" | "ocr" | "vlm";
  ref?: string;
  x?: number;
  y?: number;
  name?: string;
  confidence?: number;
  reason?: string;
  model?: string;
}

export interface ComputerGroundingDeps {
  /** 是否开启 Grounding VLM（settings.computer?.groundingVlm === true）。 */
  enabled: () => boolean;
  /** 解析可用多模态视觉模型（优先 settings.vision，其次当前会话支持识图的模型）。 */
  resolveModel: () => Model<Api> | undefined;
  /** 模型调用器（复用 ModelRuntime.completeSimple）。 */
  caller: () => VisionModelCaller | undefined;
}

const GROUNDING_SYSTEM_PROMPT = [
  "你是精准的桌面界面视觉坐标定位器（GUI Grounding）。",
  "输入是一张 Windows 应用窗口客户区截图，以及用户想点击/定位的目标元素自然语言描述（例如纯图标按钮、Canvas 控件、图表点位）。",
  "请使用 0..999 归一化坐标系定位目标的几何中心：左上角为 (0, 0)，右下角为 (999, 999)。",
  "只返回严格合法的单个 JSON 对象，不要附加任何解释或 Markdown：",
  '找到时：{"found":true,"x":512,"y":340,"confidence":0.95,"reason":"左侧工具栏第二个裁剪图标"}',
  '未找到或画面模糊无法确认时：{"found":false,"confidence":0.0,"reason":"截图中未见对应元素"}',
  "严禁猜测或编造不存在的按钮。"
].join("\n");

const MIN_GROUNDING_CONFIDENCE = 0.35;
const GROUNDING_TIMEOUT_MESSAGE = "computer-grounding-timeout";

function assistantText(message: AssistantMessage): string {
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

function clampCoord(val: number): number {
  if (val > 999 && val <= 1000) return 999;
  return Math.max(0, Math.min(999, Math.round(val)));
}

/** 解析 Grounding VLM 返回的 JSON 坐标；畸形/越界/过低置信度一律拒点。 */
export function parseGroundingResponse(rawText: string): GroundingOutcome {
  const cleaned = rawText.replace(/^```(?:json)?\s*|\s*```$/gu, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return { found: false, reason: "Grounding VLM 未返回合法 JSON，放弃点击" };
      }
    } else {
      return { found: false, reason: "Grounding VLM 未返回合法 JSON，放弃点击" };
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return { found: false, reason: "Grounding VLM 响应格式无效" };
  }
  const obj = parsed as Record<string, unknown>;
  const reason = typeof obj.reason === "string" ? obj.reason.trim() : undefined;
  const confidence = typeof obj.confidence === "number" && Number.isFinite(obj.confidence)
    ? Math.max(0, Math.min(1, obj.confidence))
    : 0.85;
  if (obj.found !== true) {
    return { found: false, confidence, reason: reason || "视觉模型未在当前窗口找到目标元素" };
  }
  const rx = Number(obj.x);
  const ry = Number(obj.y);
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx < 0 || ry < 0 || rx > 1000 || ry > 1000) {
    return { found: false, confidence, reason: "Grounding VLM 返回坐标超出 0..999 范围" };
  }
  if (confidence < MIN_GROUNDING_CONFIDENCE) {
    return {
      found: false,
      confidence,
      reason: `视觉定位置信度过低（${Math.round(confidence * 100)}%），为避免误点已放弃${reason ? `：${reason}` : ""}`
    };
  }
  return {
    found: true,
    x: clampCoord(rx),
    y: clampCoord(ry),
    confidence,
    ...(reason ? { reason } : {})
  };
}

/** 直接调用多模态视觉模型对截图中的目标元素做 0..999 坐标定位。 */
export async function groundVisualTarget(
  caller: VisionModelCaller,
  model: Model<Api>,
  targetDescription: string,
  image: VisionImage,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<GroundingOutcome> {
  const controller = new AbortController();
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  let rejectTimeout: ((err: Error) => void) | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => { rejectTimeout = reject; });
  const timeoutMs = options.timeoutMs ?? 45_000;
  const timer = setTimeout(() => {
    controller.abort();
    rejectTimeout?.(new Error(GROUNDING_TIMEOUT_MESSAGE));
  }, timeoutMs);

  try {
    const result = await Promise.race([
      caller.completeSimple(
        model,
        {
          systemPrompt: GROUNDING_SYSTEM_PROMPT,
          messages: [{
            role: "user",
            content: [
              { type: "text", text: `请定位以下界面元素的几何中心（0..999 坐标）：\n${targetDescription.trim()}` },
              { type: "image", data: image.data, mimeType: image.mimeType }
            ],
            timestamp: Date.now()
          }]
        },
        { signal: controller.signal }
      ),
      timeoutPromise
    ]);
    const text = assistantText(result);
    if (!text) return { found: false, reason: "视觉模型未返回内容" };
    return { ...parseGroundingResponse(text), model: `${model.provider}/${model.id}` };
  } catch (error) {
    if (error instanceof Error && (error.message === GROUNDING_TIMEOUT_MESSAGE || error.name === "AbortError")) {
      throw new Error("视觉坐标定位超时，请缩小目标描述或改用截图手动定位。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * 三级定位级联：
 * 先走本地零费用 UIA / WinRT OCR 精确查询，仅在确实无 UIA/文字命中时才升级到 Grounding VLM。
 */
export async function locateVisualTargetCascade(input: {
  window: string | number;
  target: string;
  invokeHelper: (op: string, args: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<DesktopHelperOutcome>;
  grounding?: ComputerGroundingDeps;
  signal?: AbortSignal;
}): Promise<CascadeLocateResult> {
  const needle = input.target.trim();
  if (!needle) throw new Error("视觉定位目标描述 target 不能为空。");

  // Tier 1 / Tier 2: 本地 UIA + WinRT OCR 快速探测（零视觉费用）
  const localObs = await input.invokeHelper("observe", {
    window: input.window,
    tree: true,
    query: needle,
    ocr: "auto",
    maxNodes: 40,
    screenshot: false
  });
  if (localObs.ok && localObs.data && typeof localObs.data.tree === "string") {
    const items = parseObserveItems(localObs.data.tree);
    if (items.length > 0) {
      const lower = needle.toLowerCase();
      const exact = items.find((item) => item.name.toLowerCase() === lower);
      const picked = exact ?? (items.length === 1 ? items[0] : undefined);
      if (picked) {
        return {
          tier: picked.source === "ocr" ? "ocr" : "uia",
          ref: picked.ref,
          ...(picked.x !== undefined && picked.y !== undefined ? { x: picked.x, y: picked.y } : {}),
          name: picked.name
        };
      }
    }
  }

  // Tier 3: Grounding VLM 视觉坐标路由
  if (!input.grounding?.enabled()) {
    throw new Error(
      `本地 UIA 与系统 OCR 未匹配到「${needle}」，且「Grounding VLM 视觉坐标路由」未开启。` +
      "请在「设置 → 通用 → 电脑控制」开启 Grounding VLM，或先调用 computer_observe(screenshot=true, annotate=true) 传 @cN / (x, y) 坐标。"
    );
  }
  const model = input.grounding.resolveModel();
  const caller = input.grounding.caller();
  if (!model || !caller) {
    throw new Error(
      "已开启 Grounding VLM，但未找到可用的多模态视觉模型。请在「设置 → 通用 → 视觉识别（图片兜底）」配置支持图片输入的模型，或切换当前会话到多模态模型。"
    );
  }

  const shotObs = await input.invokeHelper("observe", {
    window: input.window,
    tree: false,
    screenshot: true,
    ocr: "off",
    maxWidth: 1280,
    format: "jpeg"
  });
  if (!shotObs.ok) {
    throw new Error(shotObs.error || "视觉坐标路由截屏失败");
  }
  const shot = shotObs.data?.screenshot as Record<string, unknown> | undefined;
  const imageB64 = typeof shot?.imageB64 === "string" ? shot.imageB64 : "";
  const mimeType = shot?.mimeType === "image/png" ? "image/png" : "image/jpeg";
  if (!imageB64) {
    throw new Error("未能获取到目标窗口截图，无法执行 Grounding VLM 视觉定位。");
  }

  const grounded = await groundVisualTarget(caller, model, needle, { data: imageB64, mimeType }, { signal: input.signal });
  if (!grounded.found || grounded.x === undefined || grounded.y === undefined) {
    throw new Error(`Grounding VLM 未定位到「${needle}」：${grounded.reason ?? "目标不可见"}`);
  }
  return {
    tier: "vlm",
    x: grounded.x,
    y: grounded.y,
    ...(grounded.confidence !== undefined ? { confidence: grounded.confidence } : {}),
    ...(grounded.reason ? { reason: grounded.reason } : {}),
    ...(grounded.model ? { model: grounded.model } : {})
  };
}
