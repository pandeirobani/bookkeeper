import logging
import os
from pathlib import Path
from typing import Literal

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.auth import AuthState, load_auth_settings
from app.auth_middleware import add_auth_middleware
from app.errors import http_exception_handler, request_validation_error_handler
from app.frontend import add_frontend_routes
from app.origin import add_origin_verify_middleware, load_origin_secret
from app.routers import (
    auth,
    books,
    expenses,
    isbn_lookup,
    purchases,
    reading_records,
    tsundoku,
)

# uvicorn は自分のロガーしか設定しないので、app のログ（ログインの成功・失敗など）を
# 標準エラーに出す
_app_logger = logging.getLogger("app")
if not _app_logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s:     %(name)s %(message)s"))
    _app_logger.addHandler(_handler)
    _app_logger.setLevel(logging.INFO)

app = FastAPI(title="BookKeeper API")
app.add_exception_handler(RequestValidationError, request_validation_error_handler)
# FastAPIの HTTPException は Starlette のもののサブクラスなので、両方をここで扱う
app.add_exception_handler(StarletteHTTPException, http_exception_handler)

# ログイン機能は、環境変数で設定したときだけ有効（app/auth.py）。
# 設定が足りないときは、ここで例外になり起動しない
if (_auth_settings := load_auth_settings(os.environ)) is not None:
    app.state.auth = AuthState(_auth_settings)
add_auth_middleware(app)

# CloudFront の後ろに置くときは、自分の CloudFront からのリクエストだけを受け付ける
# （app/origin.py）。ログインより先に確かめるので後から足す（後に足したものが先に動く）
app.state.origin_secret = load_origin_secret(os.environ)
add_origin_verify_middleware(app)

app.include_router(auth.router)
app.include_router(books.router)
app.include_router(purchases.router)
app.include_router(reading_records.router)
app.include_router(isbn_lookup.router)
app.include_router(expenses.router)
app.include_router(tsundoku.router)


class HealthResponse(BaseModel):
    status: Literal["ok"]


@app.get("/api/health")
def health() -> HealthResponse:
    """フロントエンドとの疎通確認用"""
    return HealthResponse(status="ok")


# 本番用のイメージでは、ビルドしたフロントエンドもここから返す（app/frontend.py）。
# どのパスにも当たるルートなので、API のルートより後に足す
if static_dir := os.environ.get("STATIC_DIR"):
    add_frontend_routes(app, Path(static_dir))
