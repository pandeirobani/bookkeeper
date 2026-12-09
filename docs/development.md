# 開発環境とデータの管理

Docker を使わずに開発するときの手順と、データの保存場所・バックアップをまとめる。Docker での起動は、[README](../README.md) の「Docker で起動する」を参照。

## ローカルでの開発環境（Docker を使わない場合）

### 前提

- [uv](https://docs.astral.sh/uv/)：Python 3.13 も、uv が自動で用意する
- [Node.js](https://nodejs.org/) 22.12 以上の偶数の版（22・24 など）と npm

コマンドは、リポジトリのルート（README.md のあるディレクトリ）から実行する。バックエンドとフロントエンドのコードブロックは、それぞれ別のターミナルで実行するか、ルートに戻ってから実行する。

### 準備（初回とgit pullの後）

依存関係を入れ、DBのテーブルを最新の状態にする。すでに最新なら何もしないので、迷ったら実行してよい。

```sh
# バックエンド
cd backend
uv sync
uv run alembic upgrade head
```

```sh
# フロントエンド
cd frontend
npm install
```

- `uv run alembic upgrade head` は、DB（`backend/bookkeeper.db`）を作り、テーブルを最新の状態にする
- `uv sync` は省いてもよい。`uv run` が実行のたびに、足りない依存関係を自動で入れる
- サンプルのデータを入れるときは、`backend` で `uv run python -m app.sample_data` を実行する。本が登録されている DB には入れない。公開しているデモ環境では、起動のたびにこのサンプルに戻す（`app/demo_reset.py`、環境変数 `DEMO_RESET_ON_START=true` のときだけ。手元では設定しない）
- `npm install` は省けない。依存関係が足りないまま起動すると、`Failed to resolve import` のエラーになる

### 起動

バックエンドとフロントエンドは、別々のターミナルで起動する。

#### 手順1：バックエンドを起動する

```sh
# バックエンド（http://localhost:8000）
cd backend
uv run uvicorn app.main:app --reload
```

#### 手順2：フロントエンドを起動する

手順1とは別のターミナルで実行する。

```sh
# フロントエンド（http://localhost:5173）
cd frontend
npm run dev
```

- 開発時は Vite のプロキシにより、`/api` へのリクエストがバックエンドに転送される

#### 手順3：ブラウザで開く

http://localhost:5173 を開く。画面の下に「バックエンド：接続OK」と表示されれば、バックエンドとつながっている。

#### 止める

それぞれのターミナルで `Ctrl + C` を押す。

#### 補足

- Docker で起動したものと同じ DB（`backend/bookkeeper.db`）とポートを使うので、同時に動かさない

### テスト

準備・起動と同じく、リポジトリのルートから実行する。

```sh
# バックエンド
cd backend
uv run pytest
```

```sh
# フロントエンド
cd frontend
npm test -- --run
```

- `npm test` だけだと監視モードで起動し、ファイルを変更するたびにテストを実行し直す。止めるときは `q` か `Ctrl + C` を押す

### 整形・静的解析

コミットの前に通す。テストと同じく、リポジトリのルートから実行する。

```sh
# バックエンド
cd backend
uv run ruff check .
uv run ruff format .
```

```sh
# フロントエンド
cd frontend
npm run lint
npm run typecheck
npm run format
```

- `ruff format` と `npm run format` は、ファイルを書き換えて整形する
- `npm run typecheck` は TypeScript の型をチェックする。`npm run lint` やテスト、`npm run dev` では型の誤りを検出しないため、別に実行する

## データの保存場所とバックアップ

- 登録したデータは、SQLite のファイル `backend/bookkeeper.db` 1つに保存される
  - git の管理対象外（`.gitignore`）なので、commit や push はされない。消すと元に戻せない
- バックアップは、バックエンドを止めてから（Docker では `docker compose down`）、このファイルをコピーする
  - 書き込みの途中でコピーすると、壊れたファイルになることがあるため
- 戻すときは、バックエンドを止めてファイルを置き換えてから起動する
  - Docker では起動時にテーブルが最新の状態になる。Docker を使わない場合は、起動の前に `uv run alembic upgrade head` を実行する
  - バックアップを取った後にテーブルの変更があっても、最新の状態にそろうため
- Docker を使わない場合は、保存場所を環境変数 `DATABASE_URL` で変えられる（Docker では使わず、いつも `backend/bookkeeper.db` を使う）。`uv run alembic upgrade head` と `uv run uvicorn …` の両方を、同じ値を設定したターミナルで実行する

```sh
# macOS・Linux など
export DATABASE_URL=sqlite:////home/me/bookkeeper/bookkeeper.db
```

```powershell
# Windows（PowerShell）
$env:DATABASE_URL = "sqlite:///C:/Users/me/bookkeeper/bookkeeper.db"
```

## 本番用のイメージ

AWS などで動かすための本番用のイメージは、リポジトリのルートの `Dockerfile` で作る。開発用（`docker-compose.yml`、`backend/Dockerfile`、`frontend/Dockerfile`）とは別のもの。

| | 開発用 | 本番用 |
|---|---|---|
| 画面を返すもの | Vite の開発サーバー（Node.js） | FastAPI がビルドした静的ファイルを返す（`backend/app/frontend.py`） |
| コンテナの数 | 2 つ（backend・frontend） | 1 つ |
| ソースの変更の反映 | すぐ反映する（`--reload`、マウント） | しない（作り直す） |
| DB の場所 | `backend/bookkeeper.db` | コンテナの `/data/bookkeeper.db`（ボリュームをつなぐ） |

```sh
docker build -t bookkeeper .
docker run --rm -p 127.0.0.1:8000:8000 -v bookkeeper-data:/data -e AUTH_REQUIRED=false bookkeeper
```

本番用のイメージは、ログインの設定がなければ起動しない（[auth.md](auth.md)）。手元で画面を確かめるだけなら、上のように `-e AUTH_REQUIRED=false` でログインなしにする。ログインも確かめるときは、`AUTH_USERNAME`・`AUTH_PASSWORD_HASH`・`SESSION_SECRET`・`COOKIE_SECURE=false`（http で開くため）を書いたファイルを `--env-file` で渡す。このファイルはリポジトリに入れない。

http://localhost:8000 を開く。`-v bookkeeper-data:/data` を付けると、コンテナを作り直してもデータが残る（Docker のボリューム `bookkeeper-data` に保存される。手元の `backend/bookkeeper.db` とは別）。

イメージの作り：

- ステージを 3 つに分ける（マルチステージビルド）。フロントエンドのビルド（Node.js）、バックエンドの依存関係（uv）、実行用（Python）。最終的なイメージには実行用だけが残り、Node.js・uv・フロントエンドのソースは入らない
- バックエンドの開発用の依存関係（pytest・ruff など）は入れない
- root ではない専用のユーザー（uid 10001）で動かす
- 環境変数 `STATIC_DIR` があるときだけ、バックエンドが静的ファイルを返す。`/api/` で始まる URL は API、それ以外はファイルか index.html を返す（`/books/1` などは React Router がブラウザの中で扱う）
- 起動時に `alembic upgrade head` でテーブルを最新にする。SQLite は同時に書き込めるのが 1 つだけなので、uvicorn のワーカーは 1 つ
- `/api/health` でヘルスチェックをする
- `AUTH_REQUIRED=true` にしてあり、ログインの設定がなければ起動しない
- `.dockerignore` で、`.git`・`.claude`・手元の DB・バックアップ・`.env` などをイメージに送らない
