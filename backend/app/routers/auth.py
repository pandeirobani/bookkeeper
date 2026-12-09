"""ログイン・ログアウト・ログイン状態の確認の API（app/auth.py を参照）"""

import logging

from fastapi import APIRouter, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field

from app.auth import (
    SESSION_MAX_AGE_SECONDS,
    AuthState,
    create_session_token,
    read_session_token,
    verify_credentials,
)
from app.errors import api_error

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 長すぎる入力でハッシュの計算に時間をかけさせないよう、長さを制限する
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=200)


class MeResponse(BaseModel):
    auth_enabled: bool
    """ログイン機能が有効か（手元では無効）"""
    authenticated: bool
    """API を使えるか。ログイン機能が無効なら、いつも true"""
    username: str | None


def get_auth_state(request: Request) -> AuthState | None:
    state: AuthState | None = getattr(request.app.state, "auth", None)
    return state


def client_address(request: Request) -> str:
    """接続元（試行回数の制限に使う）"""
    return request.client.host if request.client else "unknown"


@router.post("/login", status_code=status.HTTP_204_NO_CONTENT)
def login(body: LoginRequest, request: Request, response: Response) -> None:
    auth = get_auth_state(request)
    if auth is None:
        raise api_error(
            status.HTTP_404_NOT_FOUND,
            "auth_disabled",
            [],
            "この環境ではログインは不要です",
        )

    client = client_address(request)
    if auth.limiter.is_blocked(client):
        logger.warning("ログインの試行が多すぎるので拒否しました client=%s", client)
        raise api_error(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "too_many_attempts",
            [],
            "ログインの失敗が多すぎます。しばらく待ってからやり直してください",
        )

    if not verify_credentials(auth.settings, body.username, body.password):
        auth.limiter.record_failure(client)
        logger.warning("ログインに失敗しました client=%s", client)
        # ID とパスワードのどちらが違うかは伝えない
        raise api_error(
            status.HTTP_401_UNAUTHORIZED,
            "invalid_credentials",
            [],
            "ID かパスワードが違います",
        )

    auth.limiter.reset(client)
    logger.info("ログインしました client=%s", client)
    response.set_cookie(
        key=auth.settings.cookie_name,
        value=create_session_token(auth.settings),
        max_age=SESSION_MAX_AGE_SECONDS,
        path="/",
        secure=auth.settings.cookie_secure,
        httponly=True,
        samesite="strict",
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response) -> None:
    auth = get_auth_state(request)
    if auth is not None:
        response.delete_cookie(
            key=auth.settings.cookie_name,
            path="/",
            secure=auth.settings.cookie_secure,
            httponly=True,
            samesite="strict",
        )


@router.get("/me")
def me(request: Request) -> MeResponse:
    auth = get_auth_state(request)
    if auth is None:
        return MeResponse(auth_enabled=False, authenticated=True, username=None)
    username = read_session_token(
        auth.settings, request.cookies.get(auth.settings.cookie_name)
    )
    return MeResponse(
        auth_enabled=True, authenticated=username is not None, username=username
    )
