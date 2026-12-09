"""CloudFront の後ろでの守り（app/origin.py）"""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.auth import CSRF_HEADER, CSRF_HEADER_VALUE, AuthSettings, AuthState
from app.auth import hash_password as make_hash
from app.main import app
from app.origin import (
    ORIGIN_VERIFY_HEADER,
    VIEWER_ADDRESS_HEADER,
    OriginConfigError,
    _parse_viewer_address,
    load_origin_secret,
)

SECRET = "o" * 32
VERIFIED = {ORIGIN_VERIFY_HEADER: SECRET}


@pytest.fixture
def origin_client(client: TestClient) -> Iterator[TestClient]:
    """秘密のヘッダーを有効にしたテストクライアント"""
    app.state.origin_secret = SECRET
    yield client
    app.state.origin_secret = None


class TestLoadOriginSecret:
    def test_設定がなければ確かめない(self) -> None:
        assert load_origin_secret({}) is None
        assert load_origin_secret({"ORIGIN_VERIFY_SECRET": " "}) is None

    def test_短い値は誤り(self) -> None:
        with pytest.raises(OriginConfigError, match="32 文字以上"):
            load_origin_secret({"ORIGIN_VERIFY_SECRET": "x" * 31})

    def test_値を返す(self) -> None:
        assert load_origin_secret({"ORIGIN_VERIFY_SECRET": SECRET}) == SECRET


class TestParseViewerAddress:
    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("198.51.100.10:46532", "198.51.100.10"),
            ("2001:db8::1:46532", "2001:db8::1"),
            ("[2001:db8::1]:46532", "2001:db8::1"),
            (None, None),
            ("", None),
            ("198.51.100.10", None),
            ("not-an-ip:443", None),
        ],
    )
    def test_IPを取り出す(self, value: str | None, expected: str | None) -> None:
        assert _parse_viewer_address(value) == expected


class TestVerifyOrigin:
    def test_設定がなければ今までどおり(self, client: TestClient) -> None:
        assert client.get("/api/books").status_code == 200

    def test_秘密のヘッダーがなければ403(self, origin_client: TestClient) -> None:
        response = origin_client.get("/api/books")
        assert response.status_code == 403
        assert response.json()["detail"][0]["type"] == "origin_not_verified"

    def test_値が違えば403(self, origin_client: TestClient) -> None:
        response = origin_client.get(
            "/api/books", headers={ORIGIN_VERIFY_HEADER: "x" * 32}
        )
        assert response.status_code == 403

    def test_正しければ通す(self, origin_client: TestClient) -> None:
        assert origin_client.get("/api/books", headers=VERIFIED).status_code == 200

    def test_画面のファイルも守る(self, origin_client: TestClient) -> None:
        assert origin_client.get("/openapi.json").status_code == 403

    def test_healthは中からのヘルスチェックのため通す(
        self, origin_client: TestClient
    ) -> None:
        assert origin_client.get("/api/health").status_code == 200


class TestViewerAddressForLogin:
    """CloudFront の後ろでは、ログインの失敗を利用者の IP ごとに数える"""

    @pytest.fixture
    def auth_origin_client(self, origin_client: TestClient) -> Iterator[TestClient]:
        app.state.auth = AuthState(
            AuthSettings("demo", make_hash("correct horse battery"), "s" * 32)
        )
        yield TestClient(app, base_url="https://testserver")
        del app.state.auth

    def fail_login(self, client: TestClient, viewer: str) -> int:
        response = client.post(
            "/api/auth/login",
            json={"username": "demo", "password": "wrong password"},
            headers={
                **VERIFIED,
                CSRF_HEADER: CSRF_HEADER_VALUE,
                VIEWER_ADDRESS_HEADER: f"{viewer}:12345",
            },
        )
        return response.status_code

    def test_利用者のIPごとに数える(self, auth_origin_client: TestClient) -> None:
        for _ in range(5):
            assert self.fail_login(auth_origin_client, "198.51.100.1") == 401
        assert self.fail_login(auth_origin_client, "198.51.100.1") == 429
        # 同じ CloudFront を通っていても、別の利用者は止めない
        assert self.fail_login(auth_origin_client, "198.51.100.2") == 401
