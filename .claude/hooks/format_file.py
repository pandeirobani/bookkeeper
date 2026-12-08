"""Claude Code の PostToolUse フック：Claude が編集したファイルを、その場で整形する。

- backend/ の .py は `uv run ruff format` で整形する
- frontend/ と infra/ の Prettier が扱うファイルは `npx prettier --write` で整形する
- それ以外のファイルは何もしない

整形に失敗しても編集そのものは止めない（いつも終了コード 0 で終わる）。
失敗の内容は標準エラーに出し、Claude Code のログで確かめられるようにする。
"""

import json
import subprocess
import sys
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_DIR / "backend"
FRONTEND_DIR = PROJECT_DIR / "frontend"
INFRA_DIR = PROJECT_DIR / "infra"

# 整形しないフォルダ（依存関係と、cdk synth の出力）
SKIP_DIRS = ("node_modules", "cdk.out")
PRETTIER_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".json", ".css", ".html", ".md"}


def build_command(file_path: Path) -> tuple[list[str], Path] | None:
    """整形のコマンドと、それを実行するフォルダを返す。整形しないファイルなら None"""
    if file_path.is_relative_to(BACKEND_DIR) and file_path.suffix == ".py":
        return ["uv", "run", "ruff", "format", str(file_path)], BACKEND_DIR
    for node_dir in (FRONTEND_DIR, INFRA_DIR):
        if not file_path.is_relative_to(node_dir):
            continue
        if file_path.suffix not in PRETTIER_SUFFIXES:
            return None
        if any(file_path.is_relative_to(node_dir / d) for d in SKIP_DIRS):
            return None
        return ["npx", "prettier", "--write", str(file_path)], node_dir
    return None


def main() -> int:
    # Windows の既定の文字コード（cp932）ではなく UTF-8 で Claude Code に渡す
    sys.stderr.reconfigure(encoding="utf-8")
    # Claude Code は UTF-8 の JSON を渡すが、Windows の既定は cp932 なので UTF-8 で読む
    sys.stdin.reconfigure(encoding="utf-8")
    event = json.load(sys.stdin)
    raw_path = event.get("tool_input", {}).get("file_path")
    if not raw_path:
        return 0

    file_path = Path(raw_path).resolve()
    if not file_path.is_file():
        return 0

    command = build_command(file_path)
    if command is None:
        return 0

    args, cwd = command
    # Windows では npx が npx.cmd なので、シェル経由で実行する
    result = subprocess.run(
        args,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=sys.platform == "win32",
    )
    if result.returncode != 0:
        print(f"整形に失敗しました: {' '.join(args)}", file=sys.stderr)
        print(result.stderr, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
