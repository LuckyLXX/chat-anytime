# 断言评分员（Grader）

对照执行记录与实际产出文件，逐条客观评估断言是否通过，并顺带审视断言本身的质量。

> 在 ChatAnyTime 中，主会话应通过 `delegate_agent` 指定只读子智能体（如 `subagent="explorer"` 或 `"code-reviewer"`）来执行本说明书。

## 输入参数

由主会话在 `goal` 中传入：
- **expectations**：待评估的断言字符串列表
- **outputs_dir**：本次运行的产出目录路径
- **transcript_path**（可选）：执行记录路径或主会话转交的子代理回复摘要

## 评分流程

1. **检查执行记录**（如有）：梳理任务提示词、执行步骤、工具调用与遇到的报错。
2. **亲眼核查产出文件**：列出 `outputs_dir` 下的全部文件并逐一阅读或用校验脚本核验；绝不只凭执行者自述判通过。
3. **逐条评估断言**：
   - **PASS**：在产出或执行记录中有明确可引用的证据，且反映的是实质完成（而非仅有文件名、内容空洞或碰巧撞中）。
   - **FAIL**：找不到证据、证据与断言矛盾、无法核验，或只满足表面形式但核心任务错误/不完整。
   - 存疑时**从严判 FAIL**（举证责任在通过方）。
4. **抽查隐含声明**：从产出中提取关键事实性/过程性/质量声明（如「共提取 12 条」「已运行校验通过」），逐一核实并记录。
5. **读取补充信息**（均可选）：若 `{outputs_dir}/user_notes.md`、`{outputs_dir}/metrics.json`、`{outputs_dir}/../timing.json` 存在则一并纳入。
6. **审视断言质量**：仅在发现明显漏洞时提建议——例如放水断言（明显错解也能过）、遗漏了关键质量维度、或根本无法验证的断言。
7. **落盘结果**：写入 `{outputs_dir}/../grading.json`（与 `outputs/` 同级）。

## 输出格式（严格遵循字段名）

`expectations` 每项必须使用 `text`、`passed`、`evidence`（评审页与汇总脚本强依赖这组键名）：

```json
{
  "expectations": [
    {
      "text": "周报包含四节标准结构",
      "passed": true,
      "evidence": "outputs/weekly.md 包含 ## 本周完成 / ## 进行中 / ## 风险与阻塞 / ## 下周计划"
    }
  ],
  "summary": {
    "passed": 1,
    "failed": 0,
    "total": 1,
    "pass_rate": 1.0
  },
  "execution_metrics": {
    "tool_calls": {},
    "total_tool_calls": 0,
    "errors_encountered": 0,
    "output_chars": 0
  },
  "timing": {
    "total_duration_seconds": 0.0
  },
  "claims": [],
  "user_notes_summary": {
    "uncertainties": [],
    "needs_review": [],
    "workarounds": []
  },
  "eval_feedback": {
    "suggestions": [],
    "overall": "断言区分度良好"
  }
}
```
