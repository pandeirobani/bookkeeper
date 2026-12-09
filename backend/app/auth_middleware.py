"""API をログインで守るミドルウェア（ログイン機能が有効なときだけ働く）。

- /api/ で始まる URL のうち、PUBLIC_API_PATHS 以外はログインが必要。なければ 401
- 書き込みのメソッド（POST・PUT・PATCH・DELETE）は、CSRF 対策のヘッダーが必要。
  なければ 403。ログインの API も含める（ほかのサイトから勝手にログインさせない）
- 画面の静的ファイル（/api/ 以外）は守らない。データはすべて API から取るため

エラーは、ほかの API と同じ {"detail": [{type, loc, msg}]} の形で返す。
"""

from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse

from app.auth import CSRF_HEADER, CSRF_HEADER_VALUE, AuthState, read_session_token

PUBLIC_API_PATHS = frozenset(
    {"/api/health", "/api/auth/login", "/api/auth/logout", "/api/auth/me"}
)
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def _error(status_code: int, error_type: str, msg: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"detail": [{"type": error_type, "loc": [], "msg": msg}]},
    )


def add_auth_middleware(app: FastAPI) -> None:
    @app.middleware("http")
    async def require_login(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        auth: AuthState | None = getattr(request.app.state, "auth", None)
        path = request.url.path
        if auth is None or not (path == "/api" or path.startswith("/api/")):
            return await call_next(request)

        if (
            request.method not in SAFE_METHODS
            and request.headers.get(CSRF_HEADER) != CSRF_HEADER_VALUE
        ):
            return _error(
                status.HTTP_403_FORBIDDEN,
                "csrf_header_missing",
                "この操作は、BookKeeper の画面から行ってください",
            )

        if path not in PUBLIC_API_PATHS:
            token = request.cookies.get(auth.settings.cookie_name)
            if read_session_token(auth.settings, token) is None:
                return _error(
                    status.HTTP_401_UNAUTHORIZED,
                    "not_authenticated",
                    "ログインしてください",
                )

        return await call_next(request)
