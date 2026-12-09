"""CloudFront の後ろに置いたときの、オリジン（このアプリ）側の守り。

公開する環境だけで使う。環境変数 ORIGIN_VERIFY_SECRET があるときだけ有効になる。

- 秘密のヘッダー：CloudFront は、オリジンへのリクエストに X-Origin-Verify を付ける。
  値は自分の CloudFront だけが知っている。EC2 のセキュリティグループは CloudFront の
  アドレスからだけ受け付けるが、そのアドレスは他人の CloudFront とも共通なので、
  このヘッダーで自分の CloudFront からのリクエストだと確かめる。
  ヘッダーがない・違うリクエストは 403 にする（/api/health だけは除く。コンテナの
  ヘルスチェックが中から呼ぶため。中身は {"status": "ok"} だけ）
- 接続元の IP：CloudFront の後ろでは、直接つながってくる相手は CloudFront になる。
  利用者の IP は、CloudFront が付ける CloudFront-Viewer-Address（IP:ポート）から取る。
  秘密のヘッダーを確かめた後なので、利用者が偽のヘッダーを付けても、CloudFront が
  上書きした値だけが届く
"""

import hmac
import ipaddress
from collections.abc import Awaitable, Callable, Mapping

from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse

ORIGIN_VERIFY_HEADER = "X-Origin-Verify"
VIEWER_ADDRESS_HEADER = "CloudFront-Viewer-Address"
MIN_SECRET_LENGTH = 32
UNVERIFIED_PATHS = frozenset({"/api/health"})


class OriginConfigError(RuntimeError):
    """ORIGIN_VERIFY_SECRET が正しくない"""


def load_origin_secret(env: Mapping[str, str]) -> str | None:
    """秘密のヘッダーの値を読む。設定がなければ None（確かめない）"""
    secret = env.get("ORIGIN_VERIFY_SECRET", "").strip()
    if not secret:
        return None
    if len(secret) < MIN_SECRET_LENGTH:
        raise OriginConfigError(
            f"ORIGIN_VERIFY_SECRET は {MIN_SECRET_LENGTH} 文字以上にしてください"
        )
    return secret


def _origin_secret(request: Request) -> str | None:
    secret: str | None = getattr(request.app.state, "origin_secret", None)
    return secret


def _parse_viewer_address(value: str | None) -> str | None:
    """「IP:ポート」から IP を取り出す。形が正しくなければ None"""
    if not value or ":" not in value:
        return None
    host = value.rsplit(":", 1)[0].strip("[]")
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return None


def client_address(request: Request) -> str:
    """利用者の IP（ログインの試行回数の制限に使う）。

    CloudFront の後ろ（秘密のヘッダーが有効）なら CloudFront-Viewer-Address を、
    そうでなければ直接つながってきた相手の IP を使う
    """
    if _origin_secret(request) is not None:
        viewer = _parse_viewer_address(request.headers.get(VIEWER_ADDRESS_HEADER))
        if viewer is not None:
            return viewer
    return request.client.host if request.client else "unknown"


def add_origin_verify_middleware(app: FastAPI) -> None:
    """秘密のヘッダーを確かめるミドルウェア。

    ほかのミドルウェア（ログイン）より先に動くよう、最後に足す
    """

    @app.middleware("http")
    async def verify_origin(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        secret = _origin_secret(request)
        if secret is None or request.url.path in UNVERIFIED_PATHS:
            return await call_next(request)
        received = request.headers.get(ORIGIN_VERIFY_HEADER, "")
        if not hmac.compare_digest(received.encode(), secret.encode()):
            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={
                    "detail": [
                        {
                            "type": "origin_not_verified",
                            "loc": [],
                            "msg": "このサーバーには直接アクセスできません",
                        }
                    ]
                },
            )
        return await call_next(request)
