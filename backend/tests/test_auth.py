"""app/auth.py の部品（設定・パスワードの確認・Cookie の署名・試行回数の制限）"""

import io
from typing import Literal

import pytest
from argon2 import PasswordHasher

from app import auth
from app.auth import (
    INSECURE_COOKIE_NAME,
    SECURE_COOKIE_NAME,
    AuthConfigError,
    AuthSettings,
    LoginRateLimiter,
    create_session_token,
    hash_password,
    load_auth_settings,
    read_session_token,
    verify_credentials,
)

PASSWORD = "correct horse battery"
SECRET = "s" * 32


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def settings(password_hash: str) -> AuthSettings:
    return AuthSettings(
        username="demo", password_hash=password_hash, session_secret=SECRET
    )


def full_env(password_hash: str) -> dict[str, str]:
    return {
        "AUTH_USERNAME": "demo",
        "AUTH_PASSWORD_HASH": password_hash,
        "SESSION_SECRET": SECRET,
    }


class TestLoadAuthSettings:
    def test_設定がなければ無効(self) -> None:
        assert load_auth_settings({}) is None

    def test_空白だけの値は設定なしとみなす(self) -> None:
        assert load_auth_settings({"AUTH_USERNAME": "  "}) is None

    def test_AUTH_REQUIREDなのに設定がなければ起動しない(self) -> None:
        with pytest.raises(AuthConfigError, match="AUTH_REQUIRED"):
            load_auth_settings({"AUTH_REQUIRED": "true"})

    def test_一部だけの設定は誤り(self, password_hash: str) -> None:
        env = full_env(password_hash)
        del env["SESSION_SECRET"]
        with pytest.raises(AuthConfigError, match="SESSION_SECRET"):
            load_auth_settings(env)

    def test_短い鍵は誤り(self, password_hash: str) -> None:
        env = {**full_env(password_hash), "SESSION_SECRET": "s" * 31}
        with pytest.raises(AuthConfigError, match="32 文字以上"):
            load_auth_settings(env)

    def test_Argon2idでないハッシュは誤り(self, password_hash: str) -> None:
        env = {**full_env(password_hash), "AUTH_PASSWORD_HASH": PASSWORD}
        with pytest.raises(AuthConfigError, match="Argon2id"):
            load_auth_settings(env)

    def test_そろっていれば有効(self, password_hash: str) -> None:
        settings = load_auth_settings(
            {**full_env(password_hash), "AUTH_REQUIRED": "true"}
        )
        assert settings == AuthSettings("demo", password_hash, SECRET, True)
        assert settings.cookie_name == SECURE_COOKIE_NAME

    def test_COOKIE_SECUREをfalseにできる(self, password_hash: str) -> None:
        settings = load_auth_settings(
            {**full_env(password_hash), "COOKIE_SECURE": "false"}
        )
        assert settings is not None
        assert settings.cookie_secure is False
        assert settings.cookie_name == INSECURE_COOKIE_NAME


class TestVerifyCredentials:
    def test_正しいIDとパスワード(self, settings: AuthSettings) -> None:
        assert verify_credentials(settings, "demo", PASSWORD) is True

    def test_パスワードが違う(self, settings: AuthSettings) -> None:
        assert verify_credentials(settings, "demo", PASSWORD + "x") is False

    def test_IDが違う(self, settings: AuthSettings) -> None:
        assert verify_credentials(settings, "demo2", PASSWORD) is False

    def test_IDが違ってもパスワードの確認をする(
        self, settings: AuthSettings, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """かかる時間をそろえるため、ID が違ってもハッシュの計算を省かない"""
        calls: list[str | bytes] = []

        class SpyHasher(PasswordHasher):
            def verify(self, hash: str | bytes, password: str | bytes) -> Literal[True]:
                calls.append(hash)
                return super().verify(hash, password)

        monkeypatch.setattr(auth, "_password_hasher", SpyHasher())
        verify_credentials(settings, "someone", PASSWORD)
        assert calls == [auth._DUMMY_HASH]


class TestSessionToken:
    def test_作ったトークンを読める(self, settings: AuthSettings) -> None:
        token = create_session_token(settings)
        assert read_session_token(settings, token) == "demo"

    def test_トークンがなければNone(self, settings: AuthSettings) -> None:
        assert read_session_token(settings, None) is None
        assert read_session_token(settings, "") is None

    def test_書き換えたトークンは拒否(self, settings: AuthSettings) -> None:
        token = create_session_token(settings)
        # 署名の最初の文字を変える。最後の文字は base64 の余りのビットしか
        # 持たないことがあり、A と B のように変えても同じ署名として読まれて、
        # まれにテストが失敗していた
        payload, signature = token.rsplit(".", 1)
        changed = ("A" if signature[0] != "A" else "B") + signature[1:]
        assert read_session_token(settings, f"{payload}.{changed}") is None

    def test_中身を書き換えたトークンは拒否(self, settings: AuthSettings) -> None:
        token = create_session_token(settings)
        # 中身（ユーザー名）だけを別の人に変え、署名はそのまま使う
        _, timestamp, signature = token.split(".")
        other = create_session_token(
            AuthSettings(
                username="attacker",
                password_hash=settings.password_hash,
                session_secret="x" * 32,
                cookie_secure=True,
            )
        ).split(".")[0]
        assert read_session_token(settings, f"{other}.{timestamp}.{signature}") is None

    def test_別の鍵で署名したトークンは拒否(self, settings: AuthSettings) -> None:
        other = AuthSettings("demo", settings.password_hash, "t" * 32)
        assert read_session_token(settings, create_session_token(other)) is None

    def test_IDが変わったら古いトークンは拒否(self, settings: AuthSettings) -> None:
        renamed = AuthSettings("demo2", settings.password_hash, SECRET)
        assert read_session_token(renamed, create_session_token(settings)) is None

    def test_8時間を過ぎたら拒否(
        self, settings: AuthSettings, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        token = create_session_token(settings)
        now = auth.time.time()
        monkeypatch.setattr(
            auth.time, "time", lambda: now + auth.SESSION_MAX_AGE_SECONDS + 2
        )
        assert read_session_token(settings, token) is None


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class TestLoginRateLimiter:
    def test_接続元ごとに5回失敗したら止める(self) -> None:
        limiter = LoginRateLimiter(clock=FakeClock())
        for _ in range(4):
            limiter.record_failure("a")
        assert limiter.is_blocked("a") is False
        limiter.record_failure("a")
        assert limiter.is_blocked("a") is True
        assert limiter.is_blocked("b") is False

    def test_15分たったら数え直す(self) -> None:
        clock = FakeClock()
        limiter = LoginRateLimiter(clock=clock)
        for _ in range(5):
            limiter.record_failure("a")
        clock.now += 15 * 60
        assert limiter.is_blocked("a") is False

    def test_全体で50回失敗したら全員を止める(self) -> None:
        limiter = LoginRateLimiter(clock=FakeClock())
        for i in range(50):
            limiter.record_failure(f"client-{i}")
        assert limiter.is_blocked("new-client") is True

    def test_期限を過ぎた接続元の記録は次の失敗のときに消す(self) -> None:
        clock = FakeClock()
        limiter = LoginRateLimiter(clock=clock)
        for i in range(10):
            limiter.record_failure(f"client-{i}")
        assert limiter.client_count() == 10

        clock.now += 15 * 60
        limiter.record_failure("new-client")

        # 1 回失敗して二度と来ない接続元の記録も残らない
        assert limiter.client_count() == 1

    def test_多くの接続元から失敗しても記録は全体の上限までしか増えない(
        self,
    ) -> None:
        clock = FakeClock()
        limiter = LoginRateLimiter(clock=clock)
        # ログインの処理と同じく、止められていなければ失敗を記録する。
        # 1 分ごとに 10 の接続元から 1 回ずつ、2 時間続ける
        for minute in range(120):
            clock.now += 60
            for i in range(10):
                client = f"client-{minute}-{i}"
                if not limiter.is_blocked(client):
                    limiter.record_failure(client)

        assert limiter.client_count() <= limiter.global_limit

    def test_成功したらその接続元の記録を消す(self) -> None:
        limiter = LoginRateLimiter(clock=FakeClock())
        for _ in range(5):
            limiter.record_failure("a")
        limiter.reset("a")
        assert limiter.is_blocked("a") is False


class TestCommandLine:
    def test_secretは十分に長いランダムな文字列(
        self, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert auth.main(["secret"]) == 0
        first = capsys.readouterr().out.strip()
        auth.main(["secret"])
        second = capsys.readouterr().out.strip()
        assert len(first) >= 32
        assert first != second

    def test_hashはArgon2idのハッシュを出す(
        self, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("sys.stdin", io.StringIO(PASSWORD + "\n"))
        assert auth.main(["hash", "--stdin"]) == 0
        hashed = capsys.readouterr().out.strip()
        assert hashed.startswith("$argon2id$")
        settings = AuthSettings("demo", hashed, SECRET)
        assert verify_credentials(settings, "demo", PASSWORD)

    def test_短いパスワードは断る(
        self, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("sys.stdin", io.StringIO("short\n"))
        assert auth.main(["hash", "--stdin"]) == 1
        assert "12 文字以上" in capsys.readouterr().err

    def test_2回の入力が違えば断る(
        self, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        answers = iter([PASSWORD, PASSWORD + "x"])
        monkeypatch.setattr(auth.getpass, "getpass", lambda prompt: next(answers))
        assert auth.main(["hash"]) == 1
        assert "一致しません" in capsys.readouterr().err
