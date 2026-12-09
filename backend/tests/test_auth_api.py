"""ログインの API と、API を守るミドルウェア"""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.auth import (
    CSRF_HEADER,
    CSRF_HEADER_VALUE,
    INSECURE_COOKIE_NAME,
    SECURE_COOKIE_NAME,
    AuthSettings,
    AuthState,
    hash_password,
)
from app.main import app

PASSWORD = "correct horse battery"
CSRF = {CSRF_HEADER: CSRF_HEADER_VALUE}
LOGIN = {"username": "demo", "password": PASSWORD}


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


def enable_auth(password_hash: str, *, cookie_secure: bool = True) -> AuthState:
    state = AuthState(
        AuthSettings("demo", password_hash, "s" * 32, cookie_secure=cookie_secure)
    )
    app.state.auth = state
    return state


@pytest.fixture
def auth_client(client: TestClient, password_hash: str) -> Iterator[TestClient]:
    """ログイン機能を有効にしたテストクライアント。

    Secure の Cookie を送り返すため、https の URL で呼ぶ。
    DB の差し替えは client フィクスチャのものを使う
    """
    enable_auth(password_hash)
    yield TestClient(app, base_url="https://testserver")
    del app.state.auth


def login(client: TestClient) -> None:
    response = client.post("/api/auth/login", json=LOGIN, headers=CSRF)
    assert response.status_code == 204


def error_type(response_json: dict[str, list[dict[str, object]]]) -> object:
    return response_json["detail"][0]["type"]


class TestAuthDisabled:
    """手元の環境（設定なし）では、今までどおりログインなしで使える"""

    def test_APIをそのまま使える(self, client: TestClient) -> None:
        assert client.get("/api/books").status_code == 200

    def test_書き込みにCSRFのヘッダーは要らない(self, client: TestClient) -> None:
        response = client.post("/api/books", json={"title": "本"})
        assert response.status_code == 201

    def test_meはログイン機能が無効と返す(self, client: TestClient) -> None:
        assert client.get("/api/auth/me").json() == {
            "auth_enabled": False,
            "authenticated": True,
            "username": None,
        }

    def test_loginは404(self, client: TestClient) -> None:
        response = client.post("/api/auth/login", json=LOGIN)
        assert response.status_code == 404
        assert error_type(response.json()) == "auth_disabled"


class TestProtectedApi:
    def test_ログインしていなければ401(self, auth_client: TestClient) -> None:
        response = auth_client.get("/api/books")
        assert response.status_code == 401
        assert response.json() == {
            "detail": [
                {"type": "not_authenticated", "loc": [], "msg": "ログインしてください"}
            ]
        }

    @pytest.mark.parametrize(
        "path", ["/api", "/api/expenses/summary", "/api/does-not-exist"]
    )
    def test_api以下はすべて守る(self, auth_client: TestClient, path: str) -> None:
        assert auth_client.get(path).status_code == 401

    def test_healthはログインなしで使える(self, auth_client: TestClient) -> None:
        assert auth_client.get("/api/health").status_code == 200

    def test_api以外は守らない(self, auth_client: TestClient) -> None:
        assert auth_client.get("/openapi.json").status_code == 200

    def test_ログインすれば使える(self, auth_client: TestClient) -> None:
        login(auth_client)
        assert auth_client.get("/api/books").status_code == 200
        response = auth_client.post(
            "/api/books",
            json={"title": "本"},
            headers=CSRF,
        )
        assert response.status_code == 201

    def test_書き込みはCSRFのヘッダーがなければ403(
        self, auth_client: TestClient
    ) -> None:
        login(auth_client)
        response = auth_client.post("/api/books", json={"title": "本"})
        assert response.status_code == 403
        assert error_type(response.json()) == "csrf_header_missing"

    def test_CSRFのヘッダーの値が違えば403(self, auth_client: TestClient) -> None:
        login(auth_client)
        response = auth_client.delete(
            "/api/books/1", headers={CSRF_HEADER: "XMLHttpRequest"}
        )
        assert response.status_code == 403

    def test_書き換えたCookieは401(self, auth_client: TestClient) -> None:
        login(auth_client)
        token = auth_client.cookies[SECURE_COOKIE_NAME]
        auth_client.cookies.set(SECURE_COOKIE_NAME, token[:-2] + "xx")
        assert auth_client.get("/api/books").status_code == 401

    def test_鍵を変えると今までのCookieは401(
        self, auth_client: TestClient, password_hash: str
    ) -> None:
        login(auth_client)
        app.state.auth = AuthState(AuthSettings("demo", password_hash, "t" * 32))
        assert auth_client.get("/api/books").status_code == 401


class TestLogin:
    def test_成功したら安全な属性のCookieを返す(self, auth_client: TestClient) -> None:
        response = auth_client.post("/api/auth/login", json=LOGIN, headers=CSRF)
        assert response.status_code == 204
        cookie = response.headers["set-cookie"]
        assert cookie.startswith(f"{SECURE_COOKIE_NAME}=")
        for attribute in ["HttpOnly", "Secure", "SameSite=strict", "Path=/"]:
            assert attribute.lower() in cookie.lower()
        assert "Max-Age=28800" in cookie
        assert "domain" not in cookie.lower()

    def test_CSRFのヘッダーがなければ403(self, auth_client: TestClient) -> None:
        response = auth_client.post("/api/auth/login", json=LOGIN)
        assert response.status_code == 403

    @pytest.mark.parametrize(
        "body",
        [
            {"username": "demo", "password": PASSWORD + "x"},
            {"username": "demo2", "password": PASSWORD},
        ],
    )
    def test_IDとパスワードのどちらが違っても同じ応答(
        self, auth_client: TestClient, body: dict[str, str]
    ) -> None:
        response = auth_client.post("/api/auth/login", json=body, headers=CSRF)
        assert response.status_code == 401
        assert response.json() == {
            "detail": [
                {
                    "type": "invalid_credentials",
                    "loc": [],
                    "msg": "ID かパスワードが違います",
                }
            ]
        }
        assert "set-cookie" not in response.headers

    @pytest.mark.parametrize(
        "body",
        [
            {"username": "demo"},
            {"username": "demo", "password": "x" * 201},
            {**LOGIN, "remember": True},
        ],
    )
    def test_形の正しくない入力は422(
        self, auth_client: TestClient, body: dict[str, object]
    ) -> None:
        response = auth_client.post("/api/auth/login", json=body, headers=CSRF)
        assert response.status_code == 422

    def test_5回失敗したら正しいパスワードでも429(
        self, auth_client: TestClient
    ) -> None:
        wrong = {"username": "demo", "password": "wrong password"}
        for _ in range(5):
            auth_client.post("/api/auth/login", json=wrong, headers=CSRF)
        response = auth_client.post("/api/auth/login", json=LOGIN, headers=CSRF)
        assert response.status_code == 429
        assert error_type(response.json()) == "too_many_attempts"

    def test_成功すると失敗の回数を数え直す(self, auth_client: TestClient) -> None:
        wrong = {"username": "demo", "password": "wrong password"}
        for _ in range(4):
            auth_client.post("/api/auth/login", json=wrong, headers=CSRF)
        login(auth_client)
        for _ in range(4):
            auth_client.post("/api/auth/login", json=wrong, headers=CSRF)
        login(auth_client)

    def test_ログインの成功と失敗をログに残す(
        self, auth_client: TestClient, caplog: pytest.LogCaptureFixture
    ) -> None:
        caplog.set_level("INFO", logger="app")
        auth_client.post(
            "/api/auth/login",
            json={"username": "demo", "password": "wrong password"},
            headers=CSRF,
        )
        login(auth_client)
        messages = [record.getMessage() for record in caplog.records]
        assert any("ログインに失敗しました" in m for m in messages)
        assert any("ログインしました" in m for m in messages)
        assert not any("wrong password" in m or PASSWORD in m for m in messages)

    def test_COOKIE_SECUREがfalseならSecureを付けない(
        self, client: TestClient, password_hash: str
    ) -> None:
        enable_auth(password_hash, cookie_secure=False)
        try:
            response = client.post("/api/auth/login", json=LOGIN, headers=CSRF)
            cookie = response.headers["set-cookie"]
            assert cookie.startswith(f"{INSECURE_COOKIE_NAME}=")
            assert "secure" not in cookie.lower()
            assert client.get("/api/books").status_code == 200
        finally:
            del app.state.auth


class TestMeAndLogout:
    def test_ログイン前(self, auth_client: TestClient) -> None:
        assert auth_client.get("/api/auth/me").json() == {
            "auth_enabled": True,
            "authenticated": False,
            "username": None,
        }

    def test_ログイン後(self, auth_client: TestClient) -> None:
        login(auth_client)
        assert auth_client.get("/api/auth/me").json() == {
            "auth_enabled": True,
            "authenticated": True,
            "username": "demo",
        }

    def test_ログアウトしたら使えなくなる(self, auth_client: TestClient) -> None:
        login(auth_client)
        response = auth_client.post("/api/auth/logout", headers=CSRF)
        assert response.status_code == 204
        assert "max-age=0" in response.headers["set-cookie"].lower()
        assert auth_client.get("/api/books").status_code == 401

    def test_ログアウトもCSRFのヘッダーが必要(self, auth_client: TestClient) -> None:
        assert auth_client.post("/api/auth/logout").status_code == 403
