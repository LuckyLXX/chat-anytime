#!/usr/bin/env python3
"""汇总 Skill 评测结果为 benchmark.json 与 benchmark.md（零依赖、UTF-8 安全）。

用法：
  python aggregate_benchmark.py <iteration-dir> [--skill-name NAME] [--skill-path PATH]

兼容两种目录结构与任意描述性用例目录名：
  布局 A（单次运行，直接在配置目录下）：
    <iteration-dir>/<eval-name>/{with_skill,without_skill}/grading.json
  布局 B（多次重复运行，带 run-N 子目录）：
    <iteration-dir>/<eval-name>/{with_skill,without_skill}/run-1/grading.json
  以及旧式 runs/ 子目录布局。
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

SKIP_DIRS = {"__pycache__", "node_modules", ".git", "inputs", "outputs", "skill-snapshot"}
PRIMARY_CONFIG_ORDER = ("with_skill", "new_skill", "without_skill", "old_skill")


def calculate_stats(values: list[float]) -> dict[str, float]:
    if not values:
        return {"mean": 0.0, "stddev": 0.0, "min": 0.0, "max": 0.0}
    n = len(values)
    mean = sum(values) / n
    stddev = math.sqrt(sum((x - mean) ** 2 for x in values) / (n - 1)) if n > 1 else 0.0
    return {
        "mean": round(mean, 4),
        "stddev": round(stddev, 4),
        "min": round(min(values), 4),
        "max": round(max(values), 4),
    }


def read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError) as exc:
        print(f"警告：读取 JSON 失败 {path}：{exc}", file=sys.stderr)
        return None


def find_eval_dirs(benchmark_dir: Path) -> list[Path]:
    search_dir = benchmark_dir / "runs" if (benchmark_dir / "runs").is_dir() else benchmark_dir
    eval_dirs: list[Path] = []
    for child in sorted(search_dir.iterdir()):
        if not child.is_dir() or child.name in SKIP_DIRS or child.name.startswith("."):
            continue
        has_metadata = (child / "eval_metadata.json").is_file()
        has_config_grading = any(
            sub.is_dir()
            and sub.name not in SKIP_DIRS
            and ((sub / "grading.json").is_file() or any((r / "grading.json").is_file() for r in sub.glob("run-*")))
            for sub in child.iterdir()
        )
        if has_metadata or has_config_grading or child.name.startswith("eval-"):
            eval_dirs.append(child)
    return eval_dirs


def parse_grading_run(run_dir: Path, eval_id: int, eval_name: str, run_number: int) -> dict | None:
    grading_file = run_dir / "grading.json"
    if not grading_file.is_file():
        return None
    grading = read_json(grading_file)
    if not grading:
        return None

    summary = grading.get("summary", {}) if isinstance(grading.get("summary"), dict) else {}
    expectations = grading.get("expectations", []) if isinstance(grading.get("expectations"), list) else []
    passed = summary.get("passed")
    failed = summary.get("failed")
    total = summary.get("total")
    if total is None and expectations:
        total = len(expectations)
        passed = sum(1 for item in expectations if isinstance(item, dict) and item.get("passed"))
        failed = total - passed
    total = int(total or 0)
    passed = int(passed or 0)
    failed = int(failed if failed is not None else max(0, total - passed))
    pass_rate = float(summary.get("pass_rate", (passed / total) if total > 0 else 0.0))

    timing = grading.get("timing", {}) if isinstance(grading.get("timing"), dict) else {}
    time_seconds = float(timing.get("total_duration_seconds", 0.0) or 0.0)
    tokens = 0
    timing_file = run_dir / "timing.json"
    if timing_file.is_file():
        timing_data = read_json(timing_file) or {}
        if time_seconds == 0.0:
            time_seconds = float(timing_data.get("total_duration_seconds", 0.0) or 0.0)
        tokens = int(timing_data.get("total_tokens", 0) or 0)

    metrics = grading.get("execution_metrics", {}) if isinstance(grading.get("execution_metrics"), dict) else {}
    tool_calls = int(metrics.get("total_tool_calls", 0) or 0)
    errors = int(metrics.get("errors_encountered", 0) or 0)
    if tokens == 0:
        tokens = int(metrics.get("output_chars", 0) or 0)

    notes_summary = grading.get("user_notes_summary", {}) if isinstance(grading.get("user_notes_summary"), dict) else {}
    notes: list[str] = []
    for key in ("uncertainties", "needs_review", "workarounds"):
        items = notes_summary.get(key, [])
        if isinstance(items, list):
            notes.extend(str(item) for item in items if item)

    return {
        "eval_id": eval_id,
        "eval_name": eval_name,
        "run_number": run_number,
        "pass_rate": round(pass_rate, 4),
        "passed": passed,
        "failed": failed,
        "total": total,
        "time_seconds": round(time_seconds, 2),
        "tokens": tokens,
        "tool_calls": tool_calls,
        "errors": errors,
        "expectations": expectations,
        "notes": notes,
    }


def load_run_results(benchmark_dir: Path) -> dict[str, list[dict]]:
    eval_dirs = find_eval_dirs(benchmark_dir)
    if not eval_dirs:
        print(f"未在 {benchmark_dir} 下找到评测目录", file=sys.stderr)
        return {}

    results: dict[str, list[dict]] = {}
    for idx, eval_dir in enumerate(eval_dirs, start=1):
        meta = read_json(eval_dir / "eval_metadata.json") or {}
        eval_id = meta.get("eval_id")
        if not isinstance(eval_id, int):
            parts = eval_dir.name.split("-")
            eval_id = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else idx
        eval_name = str(meta.get("eval_name") or eval_dir.name)

        for config_dir in sorted(eval_dir.iterdir()):
            if not config_dir.is_dir() or config_dir.name in SKIP_DIRS or config_dir.name.startswith("."):
                continue
            run_subdirs = sorted(p for p in config_dir.glob("run-*") if p.is_dir())
            config = config_dir.name
            if run_subdirs:
                for run_idx, run_dir in enumerate(run_subdirs, start=1):
                    suffix = run_dir.name.split("-", 1)[1]
                    run_number = int(suffix) if suffix.isdigit() else run_idx
                    parsed = parse_grading_run(run_dir, eval_id, eval_name, run_number)
                    if parsed:
                        results.setdefault(config, []).append(parsed)
            elif (config_dir / "grading.json").is_file():
                parsed = parse_grading_run(config_dir, eval_id, eval_name, 1)
                if parsed:
                    results.setdefault(config, []).append(parsed)

    # 保证主配置（with_skill / new_skill）排在基线（without_skill / old_skill）之前，delta 方向恒为「新 - 旧」。
    ordered: dict[str, list[dict]] = {}
    for key in PRIMARY_CONFIG_ORDER:
        if key in results:
            ordered[key] = results[key]
    for key in sorted(results.keys()):
        if key not in ordered:
            ordered[key] = results[key]
    return ordered


def aggregate_results(results: dict[str, list[dict]]) -> dict:
    run_summary: dict = {}
    configs = list(results.keys())
    for config in configs:
        runs = results.get(config, [])
        run_summary[config] = {
            "pass_rate": calculate_stats([r["pass_rate"] for r in runs]),
            "time_seconds": calculate_stats([r["time_seconds"] for r in runs]),
            "tokens": calculate_stats([float(r.get("tokens", 0)) for r in runs]),
        }

    primary = run_summary.get(configs[0], {}) if len(configs) >= 1 else {}
    baseline = run_summary.get(configs[1], {}) if len(configs) >= 2 else {}
    delta_pr = primary.get("pass_rate", {}).get("mean", 0.0) - baseline.get("pass_rate", {}).get("mean", 0.0)
    delta_time = primary.get("time_seconds", {}).get("mean", 0.0) - baseline.get("time_seconds", {}).get("mean", 0.0)
    delta_tokens = primary.get("tokens", {}).get("mean", 0.0) - baseline.get("tokens", {}).get("mean", 0.0)
    run_summary["delta"] = {
        "pass_rate": f"{delta_pr:+.2f}",
        "time_seconds": f"{delta_time:+.1f}",
        "tokens": f"{delta_tokens:+.0f}",
    }
    return run_summary


def generate_benchmark(benchmark_dir: Path, skill_name: str = "", skill_path: str = "") -> dict:
    results = load_run_results(benchmark_dir)
    run_summary = aggregate_results(results)

    runs: list[dict] = []
    max_run_number = 1
    for config, entries in results.items():
        for entry in entries:
            max_run_number = max(max_run_number, entry["run_number"])
            runs.append({
                "eval_id": entry["eval_id"],
                "eval_name": entry["eval_name"],
                "configuration": config,
                "run_number": entry["run_number"],
                "result": {
                    "pass_rate": entry["pass_rate"],
                    "passed": entry["passed"],
                    "failed": entry["failed"],
                    "total": entry["total"],
                    "time_seconds": entry["time_seconds"],
                    "tokens": entry["tokens"],
                    "tool_calls": entry["tool_calls"],
                    "errors": entry["errors"],
                },
                "expectations": entry["expectations"],
                "notes": entry["notes"],
            })

    eval_ids = sorted({entry["eval_id"] for entries in results.values() for entry in entries})
    return {
        "metadata": {
            "skill_name": skill_name or benchmark_dir.parent.name.replace("-workspace", ""),
            "skill_path": skill_path or "",
            "executor_model": "当前会话模型",
            "analyzer_model": "当前会话模型",
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "evals_run": eval_ids,
            "runs_per_configuration": max_run_number,
        },
        "runs": runs,
        "run_summary": run_summary,
        "notes": [],
    }


def config_label(name: str) -> str:
    return {
        "with_skill": "启用 Skill",
        "without_skill": "无 Skill 基线",
        "new_skill": "新版本 Skill",
        "old_skill": "旧版本基线",
    }.get(name, name)


def generate_markdown(benchmark: dict) -> str:
    meta = benchmark["metadata"]
    summary = benchmark["run_summary"]
    configs = [k for k in summary if k != "delta"]
    cfg_a = configs[0] if len(configs) >= 1 else "with_skill"
    cfg_b = configs[1] if len(configs) >= 2 else "without_skill"
    a = summary.get(cfg_a, {})
    b = summary.get(cfg_b, {})
    delta = summary.get("delta", {})

    lines = [
        f"# Skill 评测基准报告：{meta['skill_name']}",
        "",
        f"- **时间**：{meta['timestamp']}",
        f"- **用例编号**：{', '.join(map(str, meta['evals_run'])) or '无'}（每配置 {meta['runs_per_configuration']} 次运行）",
        "",
        "## 汇总对比",
        "",
        f"| 指标 | {config_label(cfg_a)} | {config_label(cfg_b)} | 差值 (Delta) |",
        "| --- | --- | --- | --- |",
        f"| 通过率 | {a.get('pass_rate', {}).get('mean', 0)*100:.0f}% ± {a.get('pass_rate', {}).get('stddev', 0)*100:.0f}% | "
        f"{b.get('pass_rate', {}).get('mean', 0)*100:.0f}% ± {b.get('pass_rate', {}).get('stddev', 0)*100:.0f}% | {delta.get('pass_rate', '—')} |",
        f"| 耗时 (s) | {a.get('time_seconds', {}).get('mean', 0):.1f}s ± {a.get('time_seconds', {}).get('stddev', 0):.1f}s | "
        f"{b.get('time_seconds', {}).get('mean', 0):.1f}s ± {b.get('time_seconds', {}).get('stddev', 0):.1f}s | {delta.get('time_seconds', '—')}s |",
        f"| 字符/Token | {a.get('tokens', {}).get('mean', 0):.0f} ± {a.get('tokens', {}).get('stddev', 0):.0f} | "
        f"{b.get('tokens', {}).get('mean', 0):.0f} ± {b.get('tokens', {}).get('stddev', 0):.0f} | {delta.get('tokens', '—')} |",
    ]
    if benchmark.get("notes"):
        lines.extend(["", "## 分析观察", ""])
        for note in benchmark["notes"]:
            lines.append(f"- {note}")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="汇总 Skill 评测结果为 benchmark.json 与 benchmark.md")
    parser.add_argument("benchmark_dir", type=Path, help="轮次评测目录（如 <workspace>/iteration-1）")
    parser.add_argument("--skill-name", default="", help="被测 Skill 名称")
    parser.add_argument("--skill-path", default="", help="被测 Skill 路径")
    parser.add_argument("--output", "-o", type=Path, help="benchmark.json 输出路径（默认在轮次目录下）")
    args = parser.parse_args()

    benchmark_dir = args.benchmark_dir.resolve()
    if not benchmark_dir.is_dir():
        print(f"错误：目录不存在：{benchmark_dir}", file=sys.stderr)
        sys.exit(1)

    benchmark = generate_benchmark(benchmark_dir, args.skill_name, args.skill_path)
    out_json = (args.output or (benchmark_dir / "benchmark.json")).resolve()
    out_md = out_json.with_suffix(".md")
    out_json.write_text(json.dumps(benchmark, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    out_md.write_text(generate_markdown(benchmark), encoding="utf-8")

    print(f"已生成：{out_json}")
    print(f"已生成：{out_md}")
    for cfg in [k for k in benchmark["run_summary"] if k != "delta"]:
        pr = benchmark["run_summary"][cfg]["pass_rate"]["mean"]
        print(f"  {config_label(cfg)}：{pr * 100:.1f}% 通过率")
    print(f"  差值 (Delta)：{benchmark['run_summary'].get('delta', {}).get('pass_rate', '—')}")


if __name__ == "__main__":
    main()
