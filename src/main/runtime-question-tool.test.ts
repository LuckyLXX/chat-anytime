import { describe, expect, it } from "vitest";
import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import type { QuestionRequest } from "../shared/protocol.js";
import { QuestionBroker, buildQuestionTools, normalizeQuestionItem, recoverTaggedQuestions, type QuestionOutcome } from "./runtime-question-tool.js";

/** 2026-12-11 真实 tool-audit 载荷：模型把每个问题的选项摊平成一串带 <options><item> 的字符串。 */
const FLATTENED_QUESTIONS = [
  "<options><item>内容逐字按新材料覆盖，格式沿用原文档（### 标题、- **目标**/- **举措**/- **交付物** 加粗、季度标注），去掉原文档里的通俗括号解释",
  "内容按新材料覆盖，但保留原文档里的通俗括号解释（指南针指标、摘流、流量回放等术语说明）",
  "内容与格式都按新材料原样（不加粗、不加解释），尽量少动",
  "新材料比原文档精简（去掉了「指南针」指标、摘流、流量回放等括号术语解释，部分标题也改了）。覆盖到什么程度？",
  "single",
  "<options><item>保留在总体目标下（新材料仍用 xx%、【N】 占位）",
  "按新材料严格覆盖，删掉这行说明",
  "原文档总体目标下有一行「说明：xx%、【N】 为待填数值，待26年基数核实后统一下发」，新材料里没有这行。怎么处理？",
  "single",
  "<options><item>合并成一条，保留「运维处置链路不接入大模型做实时决策」（与第12项口径一致）",
  "两条都照原文保留（我会在回复里标出重复）",
  "合并成一条，保留「生产环境不接入大模型做实时决策」",
  "第7项「引入AI辅助定位」里新材料有两条几乎重复的条目（其余文字完全相同）。怎么处理？",
  "single",
  "<options><item>照新材料覆盖，两处并存（我会在回复里提示差异）",
  "照新材料覆盖，并在总体目标处加一句备注说明两者关系",
  "新材料总体目标第三条是「同类故障重复次数不超过3个」，而第10项仍写「同类故障6个月内复发率控制在5%以内」，两处口径不同。",
  "single"
];

function createBroker(): { broker: QuestionBroker; emitted: QuestionRequest[]; dismissed: string[] } {
  const emitted: QuestionRequest[] = [];
  const dismissed: string[] = [];
  const broker = new QuestionBroker(
    (request) => emitted.push(request),
    (id) => dismissed.push(id)
  );
  return { broker, emitted, dismissed };
}

async function settled(promise: Promise<QuestionOutcome>): Promise<QuestionOutcome | undefined> {
  let outcome: QuestionOutcome | undefined;
  promise.then((value) => { outcome = value; });
  await Promise.resolve();
  await Promise.resolve();
  return outcome;
}

describe("QuestionBroker", () => {
  it("emits the request and resolves answers in order", async () => {
    const { broker, emitted } = createBroker();
    const promise = broker.request({ sessionId: "s1", toolCallId: "t1", questions: [{ text: "名字？", type: "text", options: [] }, { text: "版本？", type: "text", options: [] }] });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.questions.map((item) => item.text)).toEqual(["名字？", "版本？"]);

    expect(broker.resolve(emitted[0]!.id, ["PiDesktop", "1.0 "])).toBe(true);
    await expect(promise).resolves.toEqual({ status: "answered", answers: ["PiDesktop", "1.0"] });
  });

  it("carries the handoff model when well-formed", async () => {
    const { broker, emitted } = createBroker();
    const promise = broker.request({ sessionId: "s1", toolCallId: "t1", questions: [{ text: "审查？", type: "single", options: ["批准", "不批准"] }] });
    broker.resolve(emitted[0]!.id, ["批准计划，移交新会话实施"], { provider: "anthropic", id: "claude-haiku" });
    await expect(promise).resolves.toEqual({ status: "answered", answers: ["批准计划，移交新会话实施"], model: { provider: "anthropic", id: "claude-haiku" } });
  });

  it("ignores malformed handoff models (treated as absent)", async () => {
    const { broker, emitted } = createBroker();
    const blank = broker.request({ sessionId: "s1", toolCallId: "t1", questions: [{ text: "审查？", type: "single", options: ["批准", "不批准"] }] });
    broker.resolve(emitted[0]!.id, ["批准"], { provider: "  ", id: "anthropic" });
    await expect(blank).resolves.toEqual({ status: "answered", answers: ["批准"] });

    const wrongShape = broker.request({ sessionId: "s2", toolCallId: "t2", questions: [{ text: "审查？", type: "single", options: ["批准", "不批准"] }] });
    broker.resolve(emitted[1]!.id, ["批准"], { provider: "anthropic" } as { provider: string; id: string });
    await expect(wrongShape).resolves.toEqual({ status: "answered", answers: ["批准"] });
  });

  it("treats missing or mismatched answers as cancelled", async () => {
    const { broker, emitted } = createBroker();
    const cancelled = broker.request({ sessionId: "s1", toolCallId: "t1", questions: [{ text: "A？", type: "text", options: [] }] });
    broker.resolve(emitted[0]!.id);
    await expect(cancelled).resolves.toEqual({ status: "cancelled" });

    const mismatched = broker.request({ sessionId: "s1", toolCallId: "t2", questions: [{ text: "A？", type: "text", options: [] }, { text: "B？", type: "text", options: [] }] });
    broker.resolve(emitted[1]!.id, ["只有一个"]);
    await expect(mismatched).resolves.toEqual({ status: "cancelled" });
  });

  it("ignores resolves for unknown ids", () => {
    const { broker } = createBroker();
    expect(broker.resolve("question-99", ["x"])).toBe(false);
  });

  it("cancels only the matching session on reset and notifies dismissal", async () => {
    const { broker, emitted, dismissed } = createBroker();
    const first = broker.request({ sessionId: "s1", toolCallId: "t1", questions: [{ text: "A？", type: "text", options: [] }] });
    const second = broker.request({ sessionId: "s2", toolCallId: "t2", questions: [{ text: "B？", type: "text", options: [] }] });

    broker.reset("s1");
    await expect(first).resolves.toEqual({ status: "cancelled" });
    expect(dismissed).toEqual([emitted[0]!.id]);
    expect(await settled(second)).toBeUndefined();

    broker.reset();
    await expect(second).resolves.toEqual({ status: "cancelled" });
    expect(dismissed).toEqual([emitted[0]!.id, emitted[1]!.id]);
  });
});

describe("normalizeQuestionItem", () => {
  it("accepts the string shorthand as a plain text question", () => {
    expect(normalizeQuestionItem(" 用哪个分支？ ")).toEqual({ text: "用哪个分支？", type: "text", options: [] });
    expect(normalizeQuestionItem("   ")).toBeUndefined();
  });

  it("keeps choice questions with two or more options", () => {
    expect(normalizeQuestionItem({ text: "框架？", type: "single", options: ["React", "Vue"] })).toEqual({ text: "框架？", type: "single", options: ["React", "Vue"] });
    expect(normalizeQuestionItem({ text: "功能？", type: "multiple", options: ["A", "B", " C ", ""] })).toEqual({ text: "功能？", type: "multiple", options: ["A", "B", "C"] });
  });

  it("downgrades choice questions with fewer than two valid options to text", () => {
    expect(normalizeQuestionItem({ text: "框架？", type: "single", options: ["只有一项"] })).toEqual({ text: "框架？", type: "text", options: [] });
    expect(normalizeQuestionItem({ text: "框架？", type: "single" })).toEqual({ text: "框架？", type: "text", options: [] });
  });

  it("infers a choice question whenever options are present, even without a usable type", () => {
    // 2026-09-11 实测：模型常只给 options 不给 type，旧行为会静默丢弃选项。
    expect(normalizeQuestionItem({ text: "范围？", options: ["全部", "已填"] })).toEqual({ text: "范围？", type: "single", options: ["全部", "已填"] });
    expect(normalizeQuestionItem({ text: "范围？", type: "text", options: ["全部", "已填"] })).toEqual({ text: "范围？", type: "single", options: ["全部", "已填"] });
    expect(normalizeQuestionItem({ text: "范围？", type: "radio", options: ["全部", "已填"] })?.type).toBe("single");
    expect(normalizeQuestionItem({ text: "范围？", type: "multiple", options: ["全部", "已填"] })?.type).toBe("multiple");
  });

  it("caps options and rejects unknown types", () => {
    const capped = normalizeQuestionItem({ text: "功能？", type: "multiple", options: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"] });
    expect(capped).toEqual({ text: "功能？", type: "multiple", options: ["1", "2", "3", "4", "5", "6", "7", "8"] });
    expect(normalizeQuestionItem({ type: "text" })).toBeUndefined();
    expect(normalizeQuestionItem(42)).toBeUndefined();
  });
});

describe("recoverTaggedQuestions", () => {
  it("reassembles options + question text from a flattened tagged payload", () => {
    const recovered = recoverTaggedQuestions(FLATTENED_QUESTIONS);
    expect(recovered).toHaveLength(4);
    expect(recovered.map((item) => item.text)).toEqual([
      "新材料比原文档精简（去掉了「指南针」指标、摘流、流量回放等括号术语解释，部分标题也改了）。覆盖到什么程度？",
      "原文档总体目标下有一行「说明：xx%、【N】 为待填数值，待26年基数核实后统一下发」，新材料里没有这行。怎么处理？",
      "第7项「引入AI辅助定位」里新材料有两条几乎重复的条目（其余文字完全相同）。怎么处理？",
      "新材料总体目标第三条是「同类故障重复次数不超过3个」，而第10项仍写「同类故障6个月内复发率控制在5%以内」，两处口径不同。"
    ]);
    expect(recovered.map((item) => item.type)).toEqual(["single", "single", "single", "single"]);
    expect(recovered.map((item) => item.options.length)).toEqual([3, 2, 3, 2]);
    expect(recovered[1]!.options).toEqual(["保留在总体目标下（新材料仍用 xx%、【N】 占位）", "按新材料严格覆盖，删掉这行说明"]);
    expect(recovered[3]!.options).toEqual(["照新材料覆盖，两处并存（我会在回复里提示差异）", "照新材料覆盖，并在总体目标处加一句备注说明两者关系"]);
  });

  it("keeps a short flattened payload as one question instead of one question per option", () => {
    // 小于 5 条的摊平载荷能过旧 schema，但会把选项当问题摆给用户。
    const recovered = recoverTaggedQuestions(["<options><item>合并成一条", "两条都保留", "删掉其中一条", "第7项里有两条几乎重复的条目，怎么处理？"]);
    expect(recovered).toEqual([{ text: "第7项里有两条几乎重复的条目，怎么处理？", type: "single", options: ["合并成一条", "两条都保留", "删掉其中一条"] }]);
  });

  it("drops leftover tag text and keeps a single-option group as a text question", () => {
    expect(recoverTaggedQuestions(["<options><item>只有一项</item></options>", "用哪个分支？"])).toEqual([{ text: "用哪个分支？", type: "text", options: [] }]);
    expect(recoverTaggedQuestions(["<options><item>甲", "乙", "选哪个？", "multiple"])[0]?.type).toBe("multiple");
    expect(recoverTaggedQuestions(["没有标签的普通问题？"])).toEqual([]);
  });
});

describe("ask_question tool", () => {
  interface ToolRunResult {
    content: { type: string; text: string }[];
    details: { status: string; count: number };
  }

  // defineTool 推断的 execute 需要全部 5 个参数；测试里其余参数恒为空。
  async function runTool(tool: { execute?: unknown } | undefined, id: string, params: unknown): Promise<ToolRunResult> {
    if (!tool) throw new Error("ask_question 工具未构建");
    const execute = tool.execute as (toolCallId: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: undefined) => Promise<ToolRunResult>;
    return execute(id, params, undefined, undefined, undefined);
  }

  function toolWithBroker(): { tools: ReturnType<typeof buildQuestionTools>; broker: QuestionBroker; emitted: QuestionRequest[] } {
    const emitted: QuestionRequest[] = [];
    const broker = new QuestionBroker((request) => emitted.push(request));
    const tools = buildQuestionTools({ getSessionId: () => "session-x", broker });
    return { tools, broker, emitted };
  }

  it("asks via the broker and returns the answers as text", async () => {
    const { tools, broker, emitted } = toolWithBroker();
    const execution = runTool(tools[0], "call-1", { questions: [
      { text: "用哪个分支？", type: "single", options: ["main", "dev"] },
      { text: "要跑测试吗？", type: "text" }
    ] });
    await Promise.resolve();
    broker.resolve(emitted[0]!.id, ["main", "要"]);
    const result = await execution;

    expect(emitted[0]!.sessionId).toBe("session-x");
    expect(emitted[0]!.toolCallId).toBe("call-1");
    expect(emitted[0]!.questions[0]).toEqual({ text: "用哪个分支？", type: "single", options: ["main", "dev"] });
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(result.content[0]!.text).toContain("用哪个分支？");
    expect(result.content[0]!.text).toContain("→ main");
    expect(result.content[0]!.text).toContain("→ 要");
    expect(result.details).toEqual({ status: "answered", count: 2 });
  });

  it("reports cancellation to the model", async () => {
    const { tools, broker, emitted } = toolWithBroker();
    const execution = runTool(tools[0], "call-1", { questions: ["继续吗？"] });
    await Promise.resolve();
    broker.resolve(emitted[0]!.id);
    const result = await execution;
    expect(result.content[0]!.text).toContain("取消");
    expect(result.details).toEqual({ status: "cancelled", count: 1 });
  });

  it("rejects invalid parameter shapes without touching the broker", async () => {
    const { tools, emitted } = toolWithBroker();
    const empty = await runTool(tools[0], "call-1", { questions: [] });
    expect(empty.content[0]!.text).toContain("questions 参数无效");
    const notArray = await runTool(tools[0], "call-1", { questions: "只有一个字符串" });
    expect(notArray.content[0]!.text).toContain("questions 参数无效");
    const allInvalid = await runTool(tools[0], "call-1", { questions: ["  ", { type: "text" }, 42] });
    expect(allInvalid.content[0]!.text).toContain("questions 参数无效");
    expect(emitted).toHaveLength(0);
  });

  it("trims and caps questions at the limit", async () => {
    const { tools, broker, emitted } = toolWithBroker();
    const execution = runTool(tools[0], "call-1", { questions: ["  ", "一？", "二？", "三？", "四？", "五？", "六？", "七？"] });
    await Promise.resolve();
    expect(emitted[0]!.questions.map((item) => item.text)).toEqual(["一？", "二？", "三？", "四？", "五？"]);
    broker.resolve(emitted[0]!.id, ["1", "2", "3", "4", "5"]);
    const result = await execution;
    expect(result.details).toEqual({ status: "answered", count: 5 });
  });

  it("keeps options from the model payload (type omitted) as a single-choice question", async () => {
    // 回归：真实 tool-audit 的 args——只有 options + text，没有 type。
    const { tools, broker, emitted } = toolWithBroker();
    const execution = runTool(tools[0], "call-1", { questions: [
      { text: "收集范围？", options: ["只拉有内容的", "拉全部 32 人", "只拉必看范围"] }
    ] });
    await Promise.resolve();
    expect(emitted[0]!.questions[0]).toEqual({ text: "收集范围？", type: "single", options: ["只拉有内容的", "拉全部 32 人", "只拉必看范围"] });
    broker.resolve(emitted[0]!.id, ["只拉有内容的"]);
    await execution;
  });

  it("declares one ask_question tool with the expected shape", () => {
    const { tools } = toolWithBroker();
    expect(tools.map((tool) => tool.name)).toEqual(["ask_question"]);
  });

  it("accepts more than five raw items at the schema layer and recovers the flattened payload", async () => {
    // 回归：真实报错 "questions: expected at most 5 items"——schema 层不再整体拒绝，
    // 改为在 execute 里还原成 4 个带选项的问题并收敛到上限。
    const { tools, broker, emitted } = toolWithBroker();
    const parameters = (tools[0] as unknown as { parameters: TSchema }).parameters;
    expect(Value.Check(parameters, { questions: FLATTENED_QUESTIONS })).toBe(true);

    const execution = runTool(tools[0], "call-1", { questions: FLATTENED_QUESTIONS });
    await Promise.resolve();
    expect(emitted[0]!.questions).toHaveLength(4);
    expect(emitted[0]!.questions.every((item) => item.options.length >= 2)).toBe(true);
    expect(emitted[0]!.questions.map((item) => item.text)).toEqual(recoverTaggedQuestions(FLATTENED_QUESTIONS).map((item) => item.text));
    broker.resolve(emitted[0]!.id, ["A", "B", "C", "D"]);
    const result = await execution;
    expect(result.details).toEqual({ status: "answered", count: 4 });
  });

  it("tells the model that options alone make a choice question", () => {
    const { tools } = toolWithBroker();
    const description = tools[0]?.description ?? "";
    expect(description).toContain("第一位");
    expect(description).toContain("（推荐）");
    expect(description).toContain("options");
  });
});
