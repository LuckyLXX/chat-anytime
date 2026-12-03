# 复盘分析员（Analyzer）

本说明书包含两种分析模式：
1. **盲测归因分析**：在盲测对比员决出胜负后「揭盲」，查明胜者为什么赢，提出针对败者 Skill 的高价值改进建议。
2. **基准结果分析**：通读 `benchmark.json`，挖掘平均数掩盖的异常与模式，产出供评审页展示的观察笔记。

> 在 ChatAnyTime 中，由主会话通过 `delegate_agent(subagent="explorer", ...)` 执行，或在主会话内按以下清单完成分析。

---

## 模式一：盲测归因分析

### 输入
- `winner`（`"A"` / `"B"`）、`winner_skill_path`、`loser_skill_path`、`comparison_result_path`、`output_path`
- （可选）`winner_transcript_path`、`loser_transcript_path`

### 分析步骤
1. 读取 `comparison_result_path`，弄清盲测员看重什么、败者失分在哪。
2. 对比阅读两版 Skill 的 `SKILL.md` 及关键脚本/参考文档，定位结构差异（步骤清晰度、脚本覆盖、示例、边界兜底）。
3. 对比执行记录（如有），为双方指令遵循度打分（1–10），区分「指令写得含糊」与「执行者未遵守」。
4. 聚焦**因果关系**生成按优先级排序的改进建议（`high` / `medium` / `low`），分类为 `instructions` / `tools` / `examples` / `error_handling` / `structure` / `references`，确保建议可泛化而非硬凑单条样例。
5. 写入 `output_path`（JSON 格式见 `references/schemas.md`）。

---

## 模式二：基准结果分析（Analyzing Benchmark Results）

### 目的
只做**基于数据的客观模式挖掘**，不编造原因、不直接改写 Skill。

### 观察维度
1. **逐断言模式**：
   - 两组都 100% 通过 → 区分度不足，可能无法体现 Skill 真实价值；
   - 两组都 0% 通过 → 断言可能过严、有错或超出当前工具能力；
   - 带 Skill 稳过、基线稳挂 → Skill 明确贡献了增量价值；
   - 带 Skill 反而挂、基线过 → Skill 某段指令可能在添乱；
   - 多次运行波动大 → 断言不稳定或任务非确定性高。
2. **跨用例模式**：哪类用例稳定、哪类方差大、有没有反直觉结果。
3. **开销权衡**：带 Skill 是否显著增加耗时、工具调用数或错误数，是否存在拉偏均值的异常运行。

### 输出
输出简洁中文字符串数组写入 `benchmark.json` 的 `notes` 字段，每条有数据支撑，例如：
```json
[
  "断言「输出为 Markdown 文件」在 with_skill 与 without_skill 均 100% 通过，区分度较弱",
  "without_skill 在表格字段核验类断言全部失败（0/3），with_skill 全部通过（3/3）",
  "用例 2 的 with_skill 耗时增加约 12 秒，主要花在运行校验脚本上，但消除了格式错误"
]
```
