"""Claude Code の PreToolUse フック：Claude の git commit の前に、整形と静的解析を通す。

- Bash か PowerShell のコマンドに `git commit` が含まれるときだけ動く
- 変更のあるフォルダ（backend/、frontend/、infra/）のチェックだけを実行する
  - backend：`uv run ruff check .` / `uv run ruff format --check .`
  - frontend と infra：`npm run lint` / `npm run typecheck` / `npm run format:check`
- どれかが失敗したら、終了コード 2 で終わってコミットを止める。
  標準エラーに出した内容は Claude に伝わり、Claude が直してからやり直せる

テストは時間がかかるので、ここでは実行せず CI に任せる。
"""

import json
import re
import subprocess
import sys
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parents[2]

# git commit を探す。`git -C path commit` や `git -c key=value commit` も対象にする
GIT_COMMIT_PATTERN = re.compile(
    r"\bgit\s+(?:(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?)\s+)*commit\b"
)

CHECKS: dict[str, list[list[str]]] = {
    "backend": [
        ["uv", "run", "ruff", "check", "."],
        ["uv", "run", "ruff", "format", "--check", "."],
    ],
    "frontend": [
        ["npm", "run", "lint"],
        ["npm", "run", "typecheck"],
        ["npm", "run", "format:check"],
    ],
    "infra": [
        ["npm", "run", "lint"],
        ["npm", "run", "typecheck"],
        ["npm", "run", "format:check"],
    ],
}


def changed_top_dirs() -> set[str]:
    """変更のあるファイル（ステージ済み・未ステージ・未追跡）の最上位のフォルダ名を返す。

    `git add ... && git commit` のように 1 つのコマンドで add する場合もあるので、
    ステージ済みだけでなく作業ツリーの変更も含める
    """
    result = subprocess.run(
        ["git", "status", "--porcelain", "-uall"],
        cwd=PROJECT_DIR,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    dirs: set[str] = set()
    for line in result.stdout.splitlines():
        # 形式は "XY path" か、名前の変更なら "XY old -> new"
        path = line[3:].split(" -> ")[-1].strip('"')
        dirs.add(path.split("/", 1)[0])
    return dirs


def run_check(args: list[str], cwd: Path) -> str | None:
    """チェックを実行し、失敗したら出力を返す。成功なら None"""
    result = subprocess.run(
        args,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        # Windows では npm が npm.cmd なので、シェル経由で実行する
        shell=sys.platform == "win32",
    )
    if result.returncode == 0:
        return None
    return f"$ {' '.join(args)}（{cwd.name}/）\n{result.stdout}{result.stderr}"


def main() -> int:
    # Windows の既定の文字コード（cp932）ではなく UTF-8 で Claude Code に渡す
    sys.stderr.reconfigure(encoding="utf-8")
    # Claude Code は UTF-8 の JSON を渡すが、Windows の既定は cp932 なので UTF-8 で読む
    sys.stdin.reconfigure(encoding="utf-8")
    event = json.load(sys.stdin)
    command = event.get("tool_input", {}).get("command", "")
    if not GIT_COMMIT_PATTERN.search(command):
        return 0

    targets = [name for name in CHECKS if name in changed_top_dirs()]
    failures = [
        output
        for name in targets
        for args in CHECKS[name]
        if (output := run_check(args, PROJECT_DIR / name)) is not None
    ]
    if not failures:
        return 0

    print(
        "コミット前のチェックに失敗したので、コミットを止めました。"
        "以下を直してから、もう一度コミットしてください。\n",
        file=sys.stderr,
    )
    print("\n\n".join(failures), file=sys.stderr)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        # フック自体が壊れたときに、チェックなしでコミットが通ってしまわないよう止める
        print(
            f"コミット前のチェックのフックでエラーが起きました: {error!r}",
            file=sys.stderr,
        )
        sys.exit(2)
