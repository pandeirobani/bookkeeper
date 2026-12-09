"""本番用：ビルドしたフロントエンド（静的ファイル）をバックエンドから返す。

本番用のイメージでは、フロントエンドを `npm run build` した dist/ を同じコンテナに入れ、
環境変数 STATIC_DIR でその場所を指定する。STATIC_DIR がないとき（開発用の
docker compose やテスト）は何もしない。開発中は Vite の開発サーバーが画面を返す。

- `/api/` で始まる URL は API のもの。存在しない API は、ほかの API と同じ形の
  404 を返す
- それ以外は、ファイルがあればそれを返し、なければ index.html を返す。
  `/books/1` のような画面の URL は React Router がブラウザの中で扱うため
- `assets/` のファイルは名前に内容のハッシュが入るので、長くキャッシュさせる。
  index.html はどこにもキャッシュさせない（no-store）。no-cache（使う前に毎回
  確かめる）だと、EC2 を止めている間に CloudFront が確かめられず、古い画面を返す。
  その画面は API で失敗するので、「公開時間外」のページが出なくなる
"""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

ASSETS_CACHE_CONTROL = "public, max-age=31536000, immutable"
INDEX_CACHE_CONTROL = "no-store"


def add_frontend_routes(app: FastAPI, static_dir: Path) -> None:
    """静的ファイルを返すルートを足す。API のルートをすべて足したあとに呼ぶこと"""
    root = static_dir.resolve()
    index = root / "index.html"
    if not index.is_file():
        raise RuntimeError(f"{index} がありません。STATIC_DIR を確かめてください")

    # HEAD（中身のないヘッダーだけの問い合わせ）にも、GET と同じヘッダーで答える
    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def frontend(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise StarletteHTTPException(status_code=404)

        candidate = (root / path).resolve()
        # `..` などで static_dir の外のファイルを読ませない
        if path and candidate.is_relative_to(root) and candidate.is_file():
            cache_control = (
                ASSETS_CACHE_CONTROL
                if candidate.is_relative_to(root / "assets")
                else INDEX_CACHE_CONTROL
            )
            return FileResponse(candidate, headers={"Cache-Control": cache_control})
        return FileResponse(index, headers={"Cache-Control": INDEX_CACHE_CONTROL})
