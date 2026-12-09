"""本番用：ビルドしたフロントエンドを返すルート（app/frontend.py）のテスト"""

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.errors import http_exception_handler
from app.frontend import (
    ASSETS_CACHE_CONTROL,
    INDEX_CACHE_CONTROL,
    add_frontend_routes,
)
from app.main import app as real_app

INDEX_HTML = "<!doctype html><title>BookKeeper</title>"


@pytest.fixture
def static_dir(tmp_path: Path) -> Path:
    """npm run build の出力（dist/）に似たフォルダ"""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    (dist / "assets" / "index-abc123.js").write_text("console.log(1)", encoding="utf-8")
    (dist / "favicon.svg").write_text("<svg></svg>", encoding="utf-8")
    # dist の外に置いた、読まれてはいけないファイル
    (tmp_path / "secret.txt").write_text("secret", encoding="utf-8")
    return dist


@pytest.fixture
def client(static_dir: Path) -> TestClient:
    app = FastAPI()
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    add_frontend_routes(app, static_dir)
    return TestClient(app)


def test_トップページは_index_html_を返す(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert response.text == INDEX_HTML
    assert response.headers["cache-control"] == INDEX_CACHE_CONTROL


def test_index_html_はどこにもキャッシュさせない() -> None:
    # no-cache だと、EC2 を止めている間に CloudFront が古い画面を返す
    assert INDEX_CACHE_CONTROL == "no-store"


@pytest.mark.parametrize("path", ["/books/1", "/expenses/2026", "/tsundoku"])
def test_画面の_URL_は_index_html_を返す(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.text == INDEX_HTML


def test_assets_のファイルは長くキャッシュさせる(client: TestClient) -> None:
    response = client.get("/assets/index-abc123.js")
    assert response.status_code == 200
    assert response.text == "console.log(1)"
    assert response.headers["cache-control"] == ASSETS_CACHE_CONTROL


def test_assets_以外のファイルはキャッシュさせない(client: TestClient) -> None:
    response = client.get("/favicon.svg")
    assert response.status_code == 200
    assert response.headers["cache-control"] == INDEX_CACHE_CONTROL


@pytest.mark.parametrize("path", ["/", "/books/1", "/assets/index-abc123.js"])
def test_HEAD_にも答える(client: TestClient, path: str) -> None:
    response = client.head(path)
    assert response.status_code == 200
    assert response.content == b""


def test_API_は静的ファイルより優先される(client: TestClient) -> None:
    assert client.get("/api/health").json() == {"status": "ok"}


@pytest.mark.parametrize("path", ["/api", "/api/", "/api/no-such-api"])
def test_存在しない_API_は_index_html_ではなく_404_を返す(
    client: TestClient, path: str
) -> None:
    response = client.get(path)
    assert response.status_code == 404
    assert "detail" in response.json()


@pytest.mark.parametrize(
    "path", ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]
)
def test_static_dir_の外のファイルは返さない(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert "secret" not in response.text


def test_index_html_がなければ起動時に失敗する(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="index.html"):
        add_frontend_routes(FastAPI(), tmp_path)


def test_STATIC_DIR_がなければ静的ファイルのルートを足さない() -> None:
    # テストでは STATIC_DIR を設定していないので、本物のアプリには足されていない
    paths = {getattr(route, "path", None) for route in real_app.routes}
    assert "/{path:path}" not in paths
