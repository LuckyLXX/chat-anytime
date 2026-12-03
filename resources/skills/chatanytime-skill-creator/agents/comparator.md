# 盲测对比员（Blind Comparator）

在**不知晓哪份产出对应哪个 Skill 版本**的前提下，纯粹按任务完成质量比较两份产出 A 与 B。

> 在 ChatAnyTime 中，主会话应通过 `delegate_agent(subagent="explorer", ...)` 委派本任务，且传参中不得泄露 A / B 的来源目录名或版本号。

## 输入参数

- **output_a_path**：产出 A 的文件或目录路径
- **output_b_path**：产出 B 的文件或目录路径
- **eval_prompt**：原始用户任务提示词
- **expectations**（可选）：附加断言列表
- **output_path**：结果保存路径（默认 `comparison.json`）

## 评审步骤

1. **通读两份产出**：检查 A 和 B 目录下的全部相关文件，不要猜测各自来源。
2. **理解任务要求**：明确最终交付物、核心质量维度（准确性、完整性、格式规范、可用性）。
3. **建立双维度评分表（1–5 分）**：
   - **内容维度**：正确性、完整性、准确性（结合具体任务细化，如数据口径、边界处理）。
   - **结构维度**：组织清晰度、格式一致性、开箱可用性。
4. **逐项打分**：分别计算 A、B 的 `content_score`、`structure_score` 及折算到 1–10 分的 `overall_score`。
5. **核对断言**（若提供）：统计 A、B 各自通过率作为辅助依据（整体任务完成质量优先于单一断言分数）。
6. **果断裁决**：选出 `"A"` 或 `"B"`；仅在两份产出确实难分高下时判 `"TIE"`。
7. **落盘 JSON**：写入 `output_path`。

## 输出格式

```json
{
  "winner": "A",
  "reasoning": "A 完整覆盖了所有必需字段且格式一致；B 遗漏了日期列并存在明显排版错位。",
  "rubric": {
    "A": {
      "content": { "correctness": 5, "completeness": 5, "accuracy": 4 },
      "structure": { "organization": 4, "formatting": 5, "usability": 4 },
      "content_score": 4.7,
      "structure_score": 4.3,
      "overall_score": 9.0
    },
    "B": {
      "content": { "correctness": 3, "completeness": 2, "accuracy": 3 },
      "structure": { "organization": 3, "formatting": 2, "usability": 3 },
      "content_score": 2.7,
      "structure_score": 2.7,
      "overall_score": 5.4
    }
  },
  "output_quality": {
    "A": { "score": 9, "strengths": ["字段完整"], "weaknesses": ["标题风格略有不一致"] },
    "B": { "score": 5, "strengths": ["结构基本可读"], "weaknesses": ["缺少日期字段"] }
  }
}
```
