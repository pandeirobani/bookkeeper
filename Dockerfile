# 本番用のイメージ。フロントエンドとバックエンドを 1 つのコンテナにまとめる。
# 開発用は backend/Dockerfile と frontend/Dockerfile（docker-compose.yml）を使う。
#
#   docker build -t bookkeeper .
#   docker run --rm -p 127.0.0.1:8000:8000 -v bookkeeper-data:/data bookkeeper
#
# ステージは 3 つ。最終的なイメージに残るのは runtime だけで、Node.js・uv・
# フロントエンドのソースは入らない（小さくし、攻撃される可能性のあるものを減らす）

# --- 1. フロントエンドをビルドして、静的ファイル（dist/）にする
# できる HTML・JS・CSS は CPU の種類に関係ないので、このステージはビルドする PC の
# CPU（$BUILDPLATFORM）のまま動かす。ARM 用のイメージを x86 の PC で作るとき、
# エミュレーションで npm ci を動かすと 10 分以上かかるのを避ける
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS frontend-build
WORKDIR /build
# 依存関係だけを先に入れ、ソースの変更でこの層を作り直さないようにする
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# --- 2. バックエンドの依存関係を仮想環境に入れる（開発用の依存関係は入れない）
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS backend-build
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_FROZEN=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1
WORKDIR /build
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN uv sync --no-dev --no-install-project

# --- 3. 実行用。Python と、ビルドしたものだけを入れる
FROM python:3.13-slim-bookworm AS runtime

# root ではない専用のユーザーで動かす。乗っ取られても、コンテナの中でできることを減らす
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin bookkeeper \
    && mkdir /data \
    && chown bookkeeper /data

WORKDIR /app
COPY --from=backend-build /opt/venv /opt/venv
COPY backend/alembic.ini ./
COPY backend/migrations ./migrations
COPY backend/app ./app
COPY --from=frontend-build /build/dist ./static

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    # ビルドしたフロントエンドを、バックエンドから返す（app/frontend.py）
    STATIC_DIR=/app/static \
    # DB は /data に置く。ボリュームをつなげば、コンテナを作り直してもデータが残る
    DATABASE_URL=sqlite:////data/bookkeeper.db \
    # ログインの設定（AUTH_USERNAME・AUTH_PASSWORD_HASH・SESSION_SECRET）がなければ
    # 起動しない。設定を忘れて、ログインなしで公開してしまわないように（app/auth.py）
    AUTH_REQUIRED=true

USER bookkeeper
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"]

# DB のテーブルを最新にしてから起動する。開発用と違い、--reload は付けない。
# DEMO_RESET_ON_START=true のとき（公開しているデモ環境）だけ、起動のたびにデータを
# サンプルに戻す（app/demo_reset.py。設定がなければ何もしない）。
# SQLite は同時に書き込めるのが 1 つだけなので、ワーカーは 1 つにする
CMD ["sh", "-c", "alembic upgrade head && python -m app.demo_reset && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1"]
