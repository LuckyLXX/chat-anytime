# 评测产物 JSON Schema 定义

本文件定义 `chatanytime-skill-creator` 评测与迭代闭环使用的 JSON 文件格式。`aggregate_benchmark.py` 和 `eval-viewer/generate_review.py` 依赖其中的精确字段名，手工生成时请严格对照。

---

## 1. `evals.json`

存放位置：`<slug>-workspace/evals.json`（与目标 Skill 同级的评测工作目录）。

```json
{
  "skill_name": "weekly-report",
  "evals": [
    {
      "id": 1,
      "name": "git-log-summary",
      "prompt": "帮我整理一下本周这个仓库的进展，按已完成、进行中、下周计划出一份周报，存成 weekly.md",
      "expected_output": "基于真实 git 提交生成包含四段结构的周报 Markdown 文件，无编造条目",
      "files": [],
      "assertions": [
        "输出目录包含 .md 周报文件",
        "周报包含「本周完成」「进行中」「风险与阻塞」「下周计划」四节",
        "引用的提交记录都能在 git log 中核实"
      ]
    }
  ]
}
```

---

## 2. `eval_metadata.json`

存放位置：`<workspace>/iteration-<N>/<eval-name>/eval_metadata.json`。

```json
{
  "eval_id": 1,
  "eval_name": "git-log-summary",
  "prompt": "用户的任务提示词",
  "assertions": [
    "断言 1",
    "断言 2"
  ]
}
```

---

## 3. `timing.json`（可选）

存放位置：`<run-dir>/timing.json`。没有精确数据时可省略，禁止捏造。

```json
{
  "total_tokens": 0,
  "duration_ms": 23300,
  "total_duration_seconds": 23.3
}
```

---

## 4. `grading.json`

存放位置：`<run-dir>/grading.json`（与 `outputs/` 同级，如 `with_skill/grading.json` 或 `with_skill/run-1/grading.json`）。

> **硬约束**：`expectations` 数组每项必须使用精确字段名 `text`、`passed`、`evidence`（不能写成 `name` / `met` / `details`），评审页依赖这组键名。

```json
{
  "expectations": [
    {
      "text": "周报包含四节标准结构",
      "passed": true,
      "evidence": "在 outputs/weekly.md 中找到 ## 本周完成 / ## 进行中 / ## 风险与阻塞 / ## 下周计划"
    },
    {
      "text": "所有进展均来自真实提交",
      "passed": false,
      "evidence": "「重构支付模块」在最近 7 天 git log 中无对应提交"
    }
  ],
  "summary": {
    "passed": 1,
    "failed": 1,
    "total": 2,
    "pass_rate": 0.5
  },
  "execution_metrics": {
    "tool_calls": { "read": 3, "bash": 2, "write": 1 },
    "total_tool_calls": 6,
    "errors_encountered": 0,
    "output_chars": 1820
  },
  "timing": {
    "total_duration_seconds": 23.3
  },
  "claims": [
    {
      "claim": "本周合并了 5 个提交",
      "type": "factual",
      "verified": true,
      "evidence": "git log 输出共 5 行"
    }
  ],
  "user_notes_summary": {
    "uncertainties": [],
    "needs_review": [],
    "workarounds": []
  },
  "eval_feedback": {
    "suggestions": [
      {
        "assertion": "输出目录包含 .md 周报文件",
        "reason": "空文件也能通过，建议增加非空及章节校验"
      }
    ],
    "overall": "建议加强事实核验类断言"
  }
}
```

---

## 5. `benchmark.json`

由 `scripts/aggregate_benchmark.py` 自动生成于 `<workspace>/iteration-<N>/benchmark.json`。

```json
{
  "metadata": {
    "skill_name": "weekly-report",
    "skill_path": "D:/work/.pidesktop-skills/weekly-report",
    "executor_model": "当前会话模型",
    "analyzer_model": "当前会话模型",
    "timestamp": "2026-12-03T12:00:00Z",
    "evals_run": [1, 2],
    "runs_per_configuration": 1
  },
  "runs": [
    {
      "eval_id": 1,
      "eval_name": "git-log-summary",
      "configuration": "with_skill",
      "run_number": 1,
      "result": {
        "pass_rate": 1.0,
        "passed": 3,
        "failed": 0,
        "total": 3,
        "time_seconds": 23.3,
        "tokens": 0,
        "tool_calls": 6,
        "errors": 0
      },
      "expectations": [
        { "text": "...", "passed": true, "evidence": "..." }
      ],
      "notes": []
    }
  ],
  "run_summary": {
    "with_skill": {
      "pass_rate": { "mean": 1.0, "stddev": 0.0, "min": 1.0, "max": 1.0 },
      "time_seconds": { "mean": 23.3, "stddev": 0.0, "min": 23.3, "max": 23.3 },
      "tokens": { "mean": 0, "stddev": 0, "min": 0, "max": 0 }
    },
    "without_skill": {
      "pass_rate": { "mean": 0.33, "stddev": 0.0, "min": 0.33, "max": 0.33 },
      "time_seconds": { "mean": 18.0, "stddev": 0.0, "min": 18.0, "max": 18.0 },
      "tokens": { "mean": 0, "stddev": 0, "min": 0, "max": 0 }
    },
    "delta": {
      "pass_rate": "+0.67",
      "time_seconds": "+5.3",
      "tokens": "+0"
    }
  },
  "notes": [
    "断言「输出为 Markdown 文件」在两组均 100% 通过，区分度较弱"
  ]
}
```

---

## 6. `feedback.json`

由 `eval-viewer` 评审页保存或导出。

```json
{
  "reviews": [
    { "run_id": "git-log-summary-with_skill", "feedback": "缺风险与阻塞一节的具体负责人", "timestamp": "2026-12-03T12:10:00Z" },
    { "run_id": "git-log-summary-without_skill", "feedback": "", "timestamp": "2026-12-03T12:10:00Z" }
  ],
  "status": "complete"
}
```

---

## 7. `comparison.json` 与 `analysis.json`（进阶盲测）

- `comparison.json`：包含 `winner`（`"A"` / `"B"` / `"TIE"`）、`reasoning`、`rubric`（`content` / `structure` / `overall_score`）、`output_quality`（`score` / `strengths` / `weaknesses`）及可选 `expectation_results`。
- `analysis.json`：包含 `comparison_summary`、`winner_strengths`、`loser_weaknesses`、`instruction_following`、`improvement_suggestions`（含 `priority` / `category` / `suggestion` / `expected_impact`）和 `transcript_insights`。
