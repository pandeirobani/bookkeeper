# ログイン機能

BookKeeper を公開するときに、API をログインで守る仕組み。ログインできるのは、デモ用の 1 アカウントだけ。

**ログインは設定したときだけ有効**になる。手元の開発環境（`docker compose`、`uv run fastapi dev`）では設定しないので、今までどおりログインなしで使える。

コードは `backend/app/auth.py`（部品）、`backend/app/routers/auth.py`（API）、`backend/app/auth_middleware.py`（API を守るミドルウェア）、`frontend/src/auth/`（画面）。

## 設定（環境変数）

| 名前 | 内容 |
|---|---|
| `AUTH_USERNAME` | ID |
| `AUTH_PASSWORD_HASH` | パスワードの Argon2id のハッシュ。パスワードそのものは、どこにも保存しない |
| `SESSION_SECRET` | ログインの Cookie の署名の鍵（32 文字以上） |
| `AUTH_REQUIRED` | `true` なら、上の 3 つがそろっていないと起動しない。本番用のイメージ（ルートの `Dockerfile`）では `true` |
| `COOKIE_SECURE` | `false` なら、Cookie に `Secure` を付けない。HTTPS でない確認用の環境（CI など）だけで使う。既定は `true` |

3 つのうち一部だけを設定したときや、鍵が短いとき、ハッシュが Argon2id でないときも、設定の誤りとして起動しない。

ハッシュと鍵は、次のコマンドで作る。パスワードは画面に表示されない形で、2 回入力する。

```powershell
cd backend
uv run python -m app.auth hash
```

```powershell
uv run python -m app.auth secret
```

作った値は、コードやリポジトリには書かない。AWS では SSM パラメータストアに暗号化して置く。

## API

| API | 内容 | ログイン |
|---|---|---|
| `POST /api/auth/login` | ID とパスワードを確かめ、Cookie を返す（204） | 不要 |
| `POST /api/auth/logout` | Cookie を消す（204） | 不要 |
| `GET /api/auth/me` | ログイン機能が有効か、ログインしているか | 不要 |
| `GET /api/health` | 疎通の確認 | 不要 |
| ほかの `/api/` 以下すべて | 本・購入記録など | 必要。なければ 401 |

画面の静的ファイル（`/api/` 以外）は守らない。データはすべて API から取るので、画面のファイルだけでは何も見えない。

エラーは、ほかの API と同じ `{"detail": [{type, loc, msg}]}` の形で返す。

| 状況 | ステータス | type |
|---|---|---|
| ログインしていない | 401 | `not_authenticated` |
| ID かパスワードが違う | 401 | `invalid_credentials` |
| 書き込みに CSRF 対策のヘッダーがない | 403 | `csrf_header_missing` |
| ログインの失敗が多すぎる | 429 | `too_many_attempts` |
| ログイン機能が無効な環境で login を呼んだ | 404 | `auth_disabled` |

## ログインの状態（セッション）

ログインに成功したら、**署名付きの Cookie** を返す。中身は ID とログインした時刻で、サーバーだけが知っている鍵（`SESSION_SECRET`）で署名している。書き換えたり、自分で作ったりした Cookie は、署名が合わないので拒否する。署名は書き換えを防ぐもので、中身を隠すものではないので、Cookie に秘密の情報は入れない。

- 有効期限は 8 時間
- `HttpOnly`：JavaScript から読めない（XSS で盗まれにくい）
- `Secure`：HTTPS のときだけ送る
- `SameSite=Strict`：ほかのサイトからのリクエストには付けない
- 名前の `__Host-`：ブラウザが「Secure、Path=/、Domain なし」を強制する

DB を使わない方式なので、1 つの Cookie だけを無効にすることはできない。全員をログアウトさせたいときは `SESSION_SECRET` を変える。デモ用の 1 アカウントなので、これで十分と判断した。

## 攻撃への備え

| 攻撃 | 対策 |
|---|---|
| パスワードの総当たり | ログインの失敗を、接続元ごとに 15 分で 5 回、全体で 15 分に 50 回までに制限する。超えたら、正しいパスワードでも 429 |
| ID があるかを探る | ID とパスワードのどちらが違っても、同じ応答を返す。ID が違うときもダミーのハッシュで確かめ、かかる時間をそろえる |
| CSRF（ほかのサイトから勝手に操作させる） | `SameSite=Strict` に加え、書き込み（POST・PUT・PATCH・DELETE）では `X-Requested-With: BookKeeper` のヘッダーを求める。ほかのサイトのフォームからは、このヘッダーを付けられない。ログインとログアウトも対象 |
| 設定の漏れ | 本番用のイメージは `AUTH_REQUIRED=true`。設定がないまま、ログインなしで公開してしまうことがない（フェイルクローズ） |
| 大きな入力でハッシュの計算に時間をかけさせる | ID は 100 文字、パスワードは 200 文字まで |
| 記録 | ログインの成功・失敗・拒否を、接続元とともにログに残す。パスワードは残さない |

## 画面

| 部品 | 役割 |
|---|---|
| `auth/AuthProvider.tsx` | 画面を開いたときに `GET /api/auth/me` で 1 回だけ確かめ、ログインの状態（確認中・無効・ログイン済み・未ログイン・不明）をアプリ全体で共有する（React の Context） |
| `auth/RequireLogin.tsx` | ログインの画面以外をすべて囲む。未ログインなら `/login?next=元の画面` に移る |
| `pages/LoginPage.tsx` | ログインの画面。ログインしたら `next` の画面に戻る |
| `api/client.ts` | すべてのリクエストに `X-Requested-With: BookKeeper` を付ける。API が 401 を返したら（ログインが切れた）、AuthProvider に知らせてログインの画面に移る |
| `components/Layout.tsx` | ログイン中は ID とログアウトのボタンを出す。未ログインのときはメニューを出さない |

- ログイン機能が無効な環境では、`me` が `auth_enabled: false` を返すので、画面は今までと同じ（ログインの画面もログアウトのボタンも出ない）
- `me` を確かめられなかったとき（サーバーに接続できないなど）は、画面をそのまま出し、各画面のエラーの表示に任せる。API が 401 を返せば、そこでログインの画面に移る
- `next` は URL から来るので、誰でも好きな値を入れたリンクを作れる。ほかのサイトに飛ばされないよう（オープンリダイレクト）、`/` で始まり `//`・`/\` で始まらないパスだけを受け付け、それ以外は本の一覧に戻る（`auth/nextPath.ts`）
- ログインに失敗したら、パスワードの欄を空にする


- 試行回数の記録は、1 つのプロセスのメモリに持つ。uvicorn のワーカーが 1 つであることが前提で、再起動すると数え直しになる
- 接続元は、直接つながってきた相手の IP アドレスで数える。CloudFront の後ろに置くと CloudFront の IP アドレスになるので、そのときに見直す
