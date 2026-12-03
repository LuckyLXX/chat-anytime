#!/usr/bin/env python3
"""生成或托管 Skill 评测结果的离线中文评审页（零第三方依赖、UTF-8 / Windows 安全）。

用法：
  # 推荐：输出完全独立的单文件 HTML（离线/内网可用，无后台进程）
  python generate_review.py <iteration-dir> --skill-name "我的技能" \
    --benchmark <iteration-dir>/benchmark.json --static <iteration-dir>/review.html

  # 可选：启动本地 HTTP 服务，反馈实时自动写入 <iteration-dir>/feedback.json
  python generate_review.py <iteration-dir> --skill-name "我的技能" --port 3117
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import re
import sys
import webbrowser
from functools import partial
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

METADATA_FILES = {"transcript.md", "user_notes.md", "metrics.json"}

TEXT_EXTENSIONS = {
    ".txt", ".md", ".json", ".csv", ".tsv", ".py", ".js", ".mjs", ".cjs",
    ".ts", ".tsx", ".jsx", ".yaml", ".yml", ".xml", ".html", ".css",
    ".sh", ".ps1", ".bat", ".rb", ".go", ".rs", ".java", ".c", ".cpp",
    ".h", ".hpp", ".sql", ".r", ".toml", ".ini", ".log",
}

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"}

MIME_OVERRIDES = {
    ".svg": "image/svg+xml",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def get_mime_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in MIME_OVERRIDES:
        return MIME_OVERRIDES[ext]
    mime, _ = mimetypes.guess_type(str(path))
    return mime or "application/octet-stream"


def read_json_safe(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def find_runs(workspace: Path) -> list[dict]:
    runs: list[dict] = []
    _find_runs_recursive(workspace, workspace, runs)
    runs.sort(key=lambda r: (r.get("eval_id") if isinstance(r.get("eval_id"), int) else 10**9, r["id"]))
    return runs


def _find_runs_recursive(root: Path, current: Path, runs: list[dict]) -> None:
    if not current.is_dir():
        return
    if (current / "outputs").is_dir():
        run = build_run(root, current)
        if run:
            runs.append(run)
        return
    skip = {"node_modules", ".git", "__pycache__", "skill", "inputs", "skill-snapshot"}
    for child in sorted(current.iterdir()):
        if child.is_dir() and child.name not in skip and not child.name.startswith("."):
            _find_runs_recursive(root, child, runs)


def build_run(root: Path, run_dir: Path) -> dict | None:
    prompt = ""
    eval_id = None
    eval_name = ""

    for candidate in (run_dir / "eval_metadata.json", run_dir.parent / "eval_metadata.json", run_dir.parent.parent / "eval_metadata.json"):
        if candidate.is_file():
            meta = read_json_safe(candidate)
            if meta:
                prompt = str(meta.get("prompt") or "")
                eval_id = meta.get("eval_id")
                eval_name = str(meta.get("eval_name") or "")
                if prompt:
                    break

    if not prompt:
        for candidate in (run_dir / "transcript.md", run_dir / "outputs" / "transcript.md"):
            if candidate.is_file():
                try:
                    text = candidate.read_text(encoding="utf-8", errors="replace")
                    match = re.search(r"## (?:Eval Prompt|任务提示词)\r?\n\r?\n([\s\S]*?)(?=\r?\n##|$)", text)
                    if match:
                        prompt = match.group(1).strip()
                        break
                except OSError:
                    pass

    if not prompt:
        prompt = "（未找到提示词）"

    run_id = run_dir.relative_to(root).as_posix().replace("/", "-")
    outputs_dir = run_dir / "outputs"
    output_files: list[dict] = []
    if outputs_dir.is_dir():
        for f in sorted(outputs_dir.rglob("*")):
            if f.is_file() and f.name not in METADATA_FILES:
                rel_name = f.relative_to(outputs_dir).as_posix()
                output_files.append(embed_file(f, rel_name))

    grading = None
    for candidate in (run_dir / "grading.json", run_dir.parent / "grading.json"):
        if candidate.is_file():
            grading = read_json_safe(candidate)
            if grading:
                break

    return {
        "id": run_id,
        "eval_name": eval_name,
        "prompt": prompt,
        "eval_id": eval_id,
        "outputs": output_files,
        "grading": grading,
    }


def embed_file(path: Path, display_name: str) -> dict:
    ext = path.suffix.lower()
    mime = get_mime_type(path)
    if ext in TEXT_EXTENSIONS:
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            content = "（读取文件失败）"
        return {"name": display_name, "type": "text", "content": content}
    if ext in IMAGE_EXTENSIONS:
        try:
            b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        except OSError:
            return {"name": display_name, "type": "error", "content": "（读取图片失败）"}
        return {"name": display_name, "type": "image", "mime": mime, "data_uri": f"data:{mime};base64,{b64}"}
    if ext == ".pdf":
        try:
            b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        except OSError:
            return {"name": display_name, "type": "error", "content": "（读取 PDF 失败）"}
        return {"name": display_name, "type": "pdf", "data_uri": f"data:{mime};base64,{b64}"}
    try:
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    except OSError:
        return {"name": display_name, "type": "error", "content": "（读取文件失败）"}
    return {"name": display_name, "type": "binary", "mime": mime, "data_uri": f"data:{mime};base64,{b64}"}


def load_previous_iteration(workspace: Path) -> dict[str, dict]:
    result: dict[str, dict] = {}
    feedback_map: dict[str, str] = {}
    feedback_path = workspace / "feedback.json"
    if feedback_path.is_file():
        data = read_json_safe(feedback_path) or {}
        for item in data.get("reviews", []):
            if isinstance(item, dict) and str(item.get("feedback", "")).strip():
                feedback_map[str(item["run_id"])] = str(item["feedback"])

    for run in find_runs(workspace):
        result[run["id"]] = {
            "feedback": feedback_map.get(run["id"], ""),
            "outputs": run.get("outputs", []),
        }
    for run_id, fb in feedback_map.items():
        if run_id not in result:
            result[run_id] = {"feedback": fb, "outputs": []}
    return result


def generate_html(
    runs: list[dict],
    skill_name: str,
    previous: dict[str, dict] | None = None,
    benchmark: dict | None = None,
) -> str:
    template_path = Path(__file__).parent / "viewer.html"
    template = template_path.read_text(encoding="utf-8")

    previous_feedback: dict[str, str] = {}
    previous_outputs: dict[str, list[dict]] = {}
    if previous:
        for run_id, data in previous.items():
            if data.get("feedback"):
                previous_feedback[run_id] = data["feedback"]
            if data.get("outputs"):
                previous_outputs[run_id] = data["outputs"]

    embedded: dict[str, object] = {
        "skill_name": skill_name,
        "runs": runs,
        "previous_feedback": previous_feedback,
        "previous_outputs": previous_outputs,
    }
    if benchmark:
        embedded["benchmark"] = benchmark

    # 避免内联脚本被产出内容里的 </script> 意外截断。
    data_json = json.dumps(embedded, ensure_ascii=False).replace("</", "<\\/")
    return template.replace("/*__EMBEDDED_DATA__*/", f"const EMBEDDED_DATA = {data_json};")


class ReviewHandler(BaseHTTPRequestHandler):
    def __init__(
        self,
        workspace: Path,
        skill_name: str,
        feedback_path: Path,
        previous: dict[str, dict],
        benchmark_path: Path | None,
        *args,
        **kwargs,
    ):
        self.workspace = workspace
        self.skill_name = skill_name
        self.feedback_path = feedback_path
        self.previous = previous
        self.benchmark_path = benchmark_path
        super().__init__(*args, **kwargs)

    def do_GET(self) -> None:
        if self.path in ("/", "/index.html"):
            runs = find_runs(self.workspace)
            benchmark = read_json_safe(self.benchmark_path) if self.benchmark_path and self.benchmark_path.is_file() else None
            content = generate_html(runs, self.skill_name, self.previous, benchmark).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if self.path == "/api/feedback":
            data = self.feedback_path.read_bytes() if self.feedback_path.is_file() else b"{}"
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_error(404)

    def do_POST(self) -> None:
        if self.path != "/api/feedback":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        try:
            data = json.loads(body.decode("utf-8"))
            if not isinstance(data, dict) or "reviews" not in data:
                raise ValueError("载荷缺少 reviews 字段")
            self.feedback_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            resp = b'{"ok":true}'
            self.send_response(200)
        except (UnicodeDecodeError, json.JSONDecodeError, OSError, ValueError) as exc:
            resp = json.dumps({"error": str(exc)}, ensure_ascii=False).encode("utf-8")
            self.send_response(500)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(resp)))
        self.end_headers()
        self.wfile.write(resp)

    def log_message(self, format: str, *args: object) -> None:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="生成离线 Skill 评测评审页")
    parser.add_argument("workspace", type=Path, help="轮次评测目录（含各测试用例与 outputs/）")
    parser.add_argument("--port", "-p", type=int, default=3117, help="本地服务端口（默认 3117；被占时自动换空闲端口）")
    parser.add_argument("--skill-name", "-n", type=str, default=None, help="标题展示的 Skill 名称")
    parser.add_argument("--previous-workspace", type=Path, default=None, help="上一轮评测目录（展示前轮产出与反馈对照）")
    parser.add_argument("--benchmark", type=Path, default=None, help="benchmark.json 路径（用于定量基准标签页）")
    parser.add_argument("--static", "-s", type=Path, default=None, help="输出离线独立 HTML 文件路径（推荐，不启后台服务）")
    parser.add_argument("--open", action="store_true", dest="open_browser", help="配合 --static 时自动用默认浏览器打开")
    args = parser.parse_args()

    workspace = args.workspace.resolve()
    if not workspace.is_dir():
        print(f"错误：{workspace} 不是有效目录", file=sys.stderr)
        sys.exit(1)

    runs = find_runs(workspace)
    if not runs:
        print(f"错误：在 {workspace} 下未找到任何包含 outputs/ 的运行目录", file=sys.stderr)
        sys.exit(1)

    skill_name = args.skill_name or workspace.parent.name.replace("-workspace", "") or workspace.name
    previous = load_previous_iteration(args.previous_workspace.resolve()) if args.previous_workspace else {}
    benchmark_path = args.benchmark.resolve() if args.benchmark else None
    benchmark = read_json_safe(benchmark_path) if benchmark_path and benchmark_path.is_file() else None

    if args.static:
        target = args.static.resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        html = generate_html(runs, skill_name, previous, benchmark)
        target.write_text(html, encoding="utf-8")
        print(f"已生成离线评审页：{target}")
        if args.open_browser:
            webbrowser.open(target.as_uri())
        sys.exit(0)

    feedback_path = workspace / "feedback.json"
    handler = partial(ReviewHandler, workspace, skill_name, feedback_path, previous, benchmark_path)
    port = args.port
    try:
        server = HTTPServer(("127.0.0.1", port), handler)
    except OSError:
        server = HTTPServer(("127.0.0.1", 0), handler)
        port = server.server_address[1]

    url = f"http://127.0.0.1:{port}"
    print(f"\n  Skill 评测评审页已启动")
    print(f"  地址：{url}")
    print(f"  目录：{workspace}")
    print(f"  反馈：{feedback_path}")
    print("  按 Ctrl+C 停止。\n")
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
        server.server_close()


if __name__ == "__main__":
    main()
