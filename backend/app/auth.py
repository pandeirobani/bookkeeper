"""ログイン機能（デモ用の 1 アカウント）。

公開する環境だけで使う。設定（環境変数）がないときは無効で、手元ではログインなしで使える。

- AUTH_USERNAME：ID
- AUTH_PASSWORD_HASH：パスワードの Argon2id のハッシュ（パスワードそのものは持たない）
- SESSION_SECRET：ログインの Cookie の署名の鍵（32 文字以上のランダムな文字列）
- AUTH_REQUIRED：true なら、上の 3 つがそろっていないと起動しない（本番用のイメージ）
- COOKIE_SECURE：false なら Cookie に Secure を付けない（既定は true。HTTPS でない
  確認用の環境のため）

ログインの状態は、署名付きの Cookie（ID とログインした時刻）で持つ。DB は使わない。
SESSION_SECRET を変えると、それまでの Cookie はすべて無効になる。

ハッシュと SESSION_SECRET は次のコマンドで作る：

    uv run python -m app.auth hash      # パスワードを 2 回入力する
    uv run python -m app.auth secret
"""

import argparse
import getpass
import hmac
import secrets
import sys
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from itsdangerous import BadSignature, URLSafeTimedSerializer

SESSION_MAX_AGE_SECONDS = 8 * 60 * 60
MIN_SECRET_LENGTH = 32

# __Host- を付けると、ブラウザが「Secure で、Path=/、Domain なし」を強制する
SECURE_COOKIE_NAME = "__Host-bookkeeper_session"
INSECURE_COOKIE_NAME = "bookkeeper_session"

# CSRF 対策。ほかのサイトのフォームや単純なリクエストでは、このヘッダーを付けられない
CSRF_HEADER = "X-Requested-With"
CSRF_HEADER_VALUE = "BookKeeper"

_password_hasher = PasswordHasher()
# ID が違うときも同じだけ時間をかけるための、ダミーのハッシュ
_DUMMY_HASH = _password_hasher.hash(secrets.token_urlsafe(16))


class AuthConfigError(RuntimeError):
    """ログインの設定が足りない・正しくない"""


@dataclass(frozen=True)
class AuthSettings:
    username: str
    password_hash: str
    session_secret: str
    cookie_secure: bool = True

    @property
    def cookie_name(self) -> str:
        return SECURE_COOKIE_NAME if self.cookie_secure else INSECURE_COOKIE_NAME


def _is_true(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes"}


def load_auth_settings(env: Mapping[str, str]) -> AuthSettings | None:
    """環境変数からログインの設定を読む。設定がなければ None（ログイン機能は無効）。

    一部だけ設定されているときや、AUTH_REQUIRED なのに設定がないときは、
    設定の誤りとして AuthConfigError を投げる（ログインなしで公開してしまわないように）
    """
    names = ("AUTH_USERNAME", "AUTH_PASSWORD_HASH", "SESSION_SECRET")
    values = {name: env.get(name, "").strip() for name in names}
    missing = [name for name, value in values.items() if not value]

    if len(missing) == len(names):
        if _is_true(env.get("AUTH_REQUIRED")):
            raise AuthConfigError(
                "AUTH_REQUIRED なのに、ログインの設定（"
                + "・".join(names)
                + "）がありません"
            )
        return None
    if missing:
        raise AuthConfigError(f"ログインの設定が足りません: {'・'.join(missing)}")
    if len(values["SESSION_SECRET"]) < MIN_SECRET_LENGTH:
        raise AuthConfigError(
            f"SESSION_SECRET は {MIN_SECRET_LENGTH} 文字以上にしてください"
        )
    if not values["AUTH_PASSWORD_HASH"].startswith("$argon2id$"):
        raise AuthConfigError("AUTH_PASSWORD_HASH が Argon2id のハッシュではありません")

    return AuthSettings(
        username=values["AUTH_USERNAME"],
        password_hash=values["AUTH_PASSWORD_HASH"],
        session_secret=values["SESSION_SECRET"],
        cookie_secure=env.get("COOKIE_SECURE", "true").strip().lower() != "false",
    )


def hash_password(password: str) -> str:
    return _password_hasher.hash(password)


def verify_credentials(settings: AuthSettings, username: str, password: str) -> bool:
    """ID とパスワードを確かめる。

    ID が違うときも、ダミーのハッシュでパスワードを確かめて、かかる時間をそろえる。
    時間の差から、ID が正しいかどうかを推測されないようにする
    """
    username_matches = hmac.compare_digest(
        username.encode("utf-8"), settings.username.encode("utf-8")
    )
    target_hash = settings.password_hash if username_matches else _DUMMY_HASH
    try:
        password_matches = _password_hasher.verify(target_hash, password)
    except (VerificationError, InvalidHashError):
        password_matches = False
    return username_matches and password_matches


def _serializer(settings: AuthSettings) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.session_secret, salt="bookkeeper-session")


def create_session_token(settings: AuthSettings) -> str:
    """ログインの Cookie の値（ID と時刻に署名を付けたもの）を作る"""
    return _serializer(settings).dumps({"username": settings.username})


def read_session_token(settings: AuthSettings, token: str | None) -> str | None:
    """Cookie の値を確かめ、正しく期限内なら ID を返す。そうでなければ None"""
    if not token:
        return None
    try:
        data = _serializer(settings).loads(token, max_age=SESSION_MAX_AGE_SECONDS)
    except BadSignature:
        # 署名が合わない（書き換え・偽造・鍵の変更）か、期限切れ
        return None
    if not isinstance(data, dict) or data.get("username") != settings.username:
        return None
    return settings.username


@dataclass
class LoginRateLimiter:
    """ログインの失敗の回数を制限する（パスワードの総当たり対策）。

    接続元ごとと全体の両方で、直近 window_seconds の失敗を数える。
    1 つのプロセスのメモリに持つので、uvicorn のワーカーは 1 つが前提。

    失敗を記録するたびに、期限を過ぎた接続元の記録を消す。全体で止まっている間は
    失敗を記録しない（その前に 429 で断る）ので、残る接続元は global_limit 件までに
    なる。
    多くの接続元から1回ずつ失敗させても、メモリは増え続けない
    """

    per_client_limit: int = 5
    global_limit: int = 50
    window_seconds: float = 15 * 60
    clock: Callable[[], float] = time.monotonic
    _per_client: dict[str, deque[float]] = field(default_factory=dict)
    _global: deque[float] = field(default_factory=deque)

    def _prune(self, failures: deque[float], now: float) -> None:
        while failures and failures[0] <= now - self.window_seconds:
            failures.popleft()

    def is_blocked(self, client: str) -> bool:
        now = self.clock()
        self._prune(self._global, now)
        client_failures = self._per_client.get(client, deque())
        self._prune(client_failures, now)
        if not client_failures:
            self._per_client.pop(client, None)
        return (
            len(client_failures) >= self.per_client_limit
            or len(self._global) >= self.global_limit
        )

    def _prune_clients(self, now: float) -> None:
        """期限を過ぎた失敗を消し、失敗が残っていない接続元を辞書から除く"""
        for client in list(self._per_client):
            failures = self._per_client[client]
            self._prune(failures, now)
            if not failures:
                del self._per_client[client]

    def client_count(self) -> int:
        """失敗の記録が残っている接続元の数（テストで使う）"""
        return len(self._per_client)

    def record_failure(self, client: str) -> None:
        now = self.clock()
        self._prune_clients(now)
        self._per_client.setdefault(client, deque()).append(now)
        self._global.append(now)

    def reset(self, client: str) -> None:
        """ログインに成功したら、その接続元の失敗の記録を消す"""
        self._per_client.pop(client, None)


@dataclass
class AuthState:
    """アプリが持つログインの設定と、失敗の記録（app.state.auth に置く）"""

    settings: AuthSettings
    limiter: LoginRateLimiter = field(default_factory=LoginRateLimiter)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.auth", description="ログインの設定の値を作る"
    )
    sub = parser.add_subparsers(dest="command", required=True)
    hash_parser = sub.add_parser("hash", help="パスワードの Argon2id のハッシュを作る")
    hash_parser.add_argument(
        "--stdin",
        action="store_true",
        help="パスワードを標準入力から読む（CI など、対話できないとき）",
    )
    sub.add_parser("secret", help="SESSION_SECRET に使うランダムな文字列を作る")
    args = parser.parse_args(argv)

    if args.command == "secret":
        print(secrets.token_urlsafe(48))
        return 0

    if args.stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = getpass.getpass("パスワード: ")
        if password != getpass.getpass("もう一度: "):
            print("パスワードが一致しません", file=sys.stderr)
            return 1
    if len(password) < 12:
        print("パスワードは 12 文字以上にしてください", file=sys.stderr)
        return 1
    print(hash_password(password))
    return 0


if __name__ == "__main__":
    sys.exit(main())
