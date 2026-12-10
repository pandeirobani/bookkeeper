# AWS で動かす

BookKeeper を AWS の EC2 で動かし、CloudFront で HTTPS にして公開する手順と、構成の判断をまとめる。構成は [infra/](../infra/) の CDK（TypeScript）で書いている。仕組み（permissions・IAM・SCP など）は [harness.md](harness.md) を参照。

利用者は `https://xxxx.cloudfront.net` で開き、ログイン（[auth.md](auth.md)）して使う。公開するのは**平日 8:00〜20:00（日本時間）**だけで、夜と土日は EC2 を止めて料金を抑える。止めている間は「公開時間外」のページを出す。

## 構成

```
利用者 ─HTTPS─→ CloudFront（xxxx.cloudfront.net。証明書は CloudFront の既定のもの）
                    │ HTTPS（TLS 1.2 以上）＋ 秘密のヘッダー X-Origin-Verify
                    ↓
 ┌─ VPC（ap-northeast-1a、パブリックサブネットだけ）──────────────┐
 │  EC2 t4g.micro（Amazon Linux 2023、ARM）  origin.<ドメイン>         │
 │   ├ nginx：443 番で受ける（Let's Encrypt の証明書）                 │
 │   └ Docker のコンテナ：EC2 の中の 127.0.0.1:8000                    │
 │  セキュリティグループ：CloudFront のアドレスからの 443 番だけ        │
 └────────────────────────────────────────────┘
Route 53：origin.<ドメイン> → EC2 のパブリック IP（EC2 が起動のたびに書き込む）
EventBridge Scheduler：平日 7:50 に起動、20:00 に停止
S3：止めている間のページ（CloudFront からだけ読める）
```

| 判断 | 理由 |
|---|---|
| 利用者向けの URL は CloudFront の既定のもの（`*.cloudfront.net`） | 独自ドメインを付けるには、証明書（ACM）を us-east-1 に作る必要があり、組織の SCP（東京以外を拒否）とぶつかる。証明書は無料で自動 |
| CloudFront から EC2 までも HTTPS | パスワードが平文で流れる区間を残さない。CloudFront はオリジンに、信頼できる認証局の証明書を求める（自己署名は不可）ので、買ったドメインの `origin.<ドメイン>` で Let's Encrypt の証明書を取る |
| 証明書の所有の証明は DNS（Route 53 の TXT レコード） | 80 番を開けずに済む。EC2 のロールは `_acme-challenge.origin.<ドメイン>` の TXT レコードだけを書き換えられる |
| セキュリティグループは CloudFront のプレフィックスリストからの 443 番だけ | CloudFront を通らない接続を受け付けない。プレフィックスリストはルール 55 個分として数えられる |
| 秘密のヘッダー | プレフィックスリストは他人の CloudFront とも共通なので、自分の CloudFront だけが付ける値をアプリで確かめる。値は SSM パラメータ（String）に置き、CloudFront の設定にはデプロイのときに読み込む（テンプレートには名前だけ）。CloudFront の設定で読むため SecureString にはできない |
| VPC オリジン（EC2 をプライベートサブネットに置く）は使わない | いちばん安全な形だが、プライベートサブネットから ECR・SSM・openBD に出るために NAT か VPC エンドポイントが要り、月 45 ドル以上かかる |
| `/api/*` はキャッシュしない | ログインの Cookie と、利用者の IP（`CloudFront-Viewer-Address`）、CSRF 対策のヘッダーをオリジンに渡す。Host は渡さない（渡すと、オリジンの証明書を cloudfront.net の名前で確かめることになる） |
| セキュリティヘッダー | CloudFront の管理ポリシー（SecurityHeadersPolicy）で HSTS などを付ける |
| 夜と土日は EC2 を止める（EventBridge Scheduler） | EC2 とパブリック IPv4 は動いている時間で料金がかかる。使われにくい時間に止めると、月 約 11.6 ドルが約 4.2 ドルになる。Scheduler のロールは、この EC2 1 台の起動と停止だけができる。祝日は考えない |
| Elastic IP（固定の IP）を使わない | 止めている間も料金がかかる。代わりに、EC2 が起動のたびに IMDSv2 から自分のパブリック IP を読み、`origin.<ドメイン>` の A レコードを書き換える（systemd のサービス。10 分ごとにも書き直す）。EC2 のロールが書き換えられるのは、この A レコードの UPSERT だけ |
| A レコードは CloudFormation で管理しない | 起動のたびに IP が変わり、CloudFormation の記録と実物がずれるため。そのため `cdk destroy` では消えない（下の「消す」） |
| 止めている間のページは S3 に置き、CloudFront のエラーページにする | オリジンに届かない（502・503・504）ときに返す。S3 は公開せず、CloudFront からだけ読める（OAC）。起動したらすぐ戻るよう、エラーは 10 秒しかキャッシュしない。オリジンへの接続の待ち時間も短くしている（5 秒 × 2 回） |
| 画面の入口（`index.html`）は `no-store` にする | `no-cache`（使う前に毎回確かめる）だと、止めている間に CloudFront が確かめられず、キャッシュの古い画面を返す（`RefreshHit`）。その画面は API で失敗し、「公開時間外」のページが出ない。あわせて、画面のキャッシュポリシーは最小 TTL を 0 にした自分のものを使う。AWS 管理の CachingOptimized は最小 TTL が 1 秒で、最小 TTL が 0 より大きいと `no-store` でもキャッシュされる（AWS 管理の UseOriginCacheControlHeaders は Host をキーに含めて渡すので使わない）。CloudFront は圧縮あり・なしを別々にキャッシュするので、確かめるときはブラウザと同じ `Accept-Encoding` を付ける |
| 画面を開いたまま止まったとき | API が 503 と HTML を返すので、画面に「公開時間外です（平日 8:00〜20:00）」と出す（`frontend/src/api/client.ts`） |
| NAT ゲートウェイを使わない | 時間あたりの料金が高い（月 30 ドル以上）。EC2 をパブリックサブネットに置き、パブリック IPv4 で外（ECR・SSM・openBD）に出る |
| VPC エンドポイントを使わない | ECR と SSM で 4 つ以上必要で、パブリック IPv4 より高い。また openBD（AWS の外）には届かない |
| SSH のポートは開けない | 人は SSM の Session Manager でつなぐ |
| 接続は SSM の Session Manager | 鍵ファイルが不要。使える人を IAM（SSO）で決められ、接続の記録が CloudTrail に残る |
| コンテナのポートは EC2 の中の 127.0.0.1 にだけ出す | 外からは nginx（HTTPS）を通らないと届かない |
| t4g（ARM・Graviton） | 同じ性能の x86 より安い。nano（0.5GB）では Docker と Python に足りない恐れがあるので micro |
| IMDSv2 必須、EBS 暗号化 | EC2 の基本のセキュリティ設定 |
| EC2 の IAM ロールは最小限 | Session Manager の接続に要る 5 つの操作、bootstrap の ECR リポジトリからのイメージの取得、起動時に読むパラメータの読み取り、証明書のための TXT レコードと `origin.<ドメイン>` の A レコードの書き換えだけ。AWS 管理の AmazonSSMManagedInstanceCore は、`ssm:GetParameter` をすべてのパラメータに許可していて広すぎるので使わない |
| ログインの設定は SSM パラメータストアに置く | 下の「ログインの設定」を参照 |
| AZ を明示する（ap-northeast-1a） | 省くと `cdk synth` のたびに AZ の一覧を AWS に問い合わせ、CI で失敗する |

これらの判断は、`infra/test/bookkeeper-stack.test.ts` のテストでも確かめている（NAT がない、受信は CloudFront からの 443 番だけ、インスタンスの種類が SCP で許可したもの、IMDSv2、暗号化、Session Manager の最小限の権限、AWS 管理のポリシーと管理者の権限がない、読めるパラメータ、Route 53 で書き換えられるレコード、起動時にパラメータを読む、テンプレートに秘密の値がない、ポートが 127.0.0.1、証明書の取得と更新、オリジンへの HTTPS と秘密のヘッダー、`/api/*` のキャッシュと渡すヘッダー、セキュリティヘッダー）。

## SSM パラメータストアに置く設定

本番用のイメージは、ログインの設定がないと起動しない（[auth.md](auth.md)）。設定は SSM パラメータストアに置き、EC2 の起動時（ユーザーデータ）に読んでコンテナに渡す。

| パラメータ | 種類 | 環境変数 |
|---|---|---|
| `/bookkeeper/auth/username` | String | `AUTH_USERNAME` |
| `/bookkeeper/auth/password-hash` | SecureString | `AUTH_PASSWORD_HASH` |
| `/bookkeeper/auth/session-secret` | SecureString | `SESSION_SECRET` |
| `/bookkeeper/origin/verify-secret` | String | `ORIGIN_VERIFY_SECRET`（CloudFront の秘密のヘッダーの値） |

- SecureString は、AWS 管理の KMS の鍵 `aws/ssm` で暗号化して保存する。この鍵は、鍵のポリシーでアカウント内の IAM の主体に復号を許可しているので、EC2 のロールに `kms:Decrypt` は足さない
- パラメータは CDK では作らず、人が CLI で作る。CloudFormation は SecureString を作れず、秘密の値をコードやテンプレートに残さないため
- EC2 では、読んだ値を `/run/bookkeeper/app.env`（メモリ上。root だけが読める）に書き、`docker run --env-file` で渡したらすぐ消す。コンテナの設定には残るので、EC2 の root は `docker inspect` で見られる
- `cdk destroy` の後もパラメータは残す。標準のパラメータは無料で、次の deploy でそのまま使う

## デモデータの初期化

公開しているのはデモ環境なので、応募先の人が登録したデータは毎朝消して、サンプルのデータ（`backend/app/sample_data.py` の本 8 冊）に戻す。

- 本番用のイメージは、起動のたびに `alembic upgrade head` の後で `python -m app.demo_reset` を実行する。環境変数 `DEMO_RESET_ON_START=true` のときだけ初期化し、なければ何もしない。EC2 の `docker run` でだけ付けるので、手元の DB は消えない
- EC2 は平日の毎朝 7:50 に起動するので、毎朝初期化される。日中に登録したデータは、その日のうちは残る。手で起動したときや deploy の後にも初期化される
- 本・購入記録・読書記録をすべて消してからサンプルを入れる。1 つのトランザクションで行うので、途中で失敗しても半端な状態にならない。ログインの設定は DB にないので変わらない
- 画面の上に「デモ環境です。登録したデータは、平日の毎朝初期化されます」と出す（`/api/health` の `demo`）
- 決まった時刻に別に初期化する仕組み（EventBridge Scheduler から SSM Run Command）は使わない。部品と権限が増えるうえ、毎朝の起動とほぼ同じ時刻になるため

## イメージ

`cdk deploy` のときに、ルートの `Dockerfile` から ARM 用のイメージをビルドし、bootstrap の ECR に置く。EC2 は起動時（ユーザーデータ）に ECR からイメージを取得して起動する。イメージが変わると EC2 を作り直す。

x86 の PC で ARM 用にビルドすると、Docker のエミュレーションで動くので遅い。フロントエンドのビルドの結果（HTML・JS・CSS）は CPU の種類に関係ないので、そのステージはビルドする PC の CPU のまま動かしている（`FROM --platform=$BUILDPLATFORM`）。これで 13 分ほどかかっていたビルドが 1 分半になった。

## 料金（東京、2026-12 に公式で確認）

| もの | 単価 | 平日 8〜20 時だけ動かすと（月） |
|---|---|---|
| EC2 t4g.micro | 0.0108 ドル/時 | 約 2.9 ドル（ずっと動かすと 7.9 ドル） |
| パブリック IPv4 | 0.005 ドル/時。止めている間は IP を手放すのでかからない | 約 1.3 ドル（ずっと動かすと 3.7 ドル） |
| EBS gp3 8GB | 止めている間もかかる | 1 ドル前後 |
| SSM Session Manager | EC2 なら追加料金なし | 0 |
| SSM パラメータストア（標準のパラメータ） | 保存も、通常の頻度の API の呼び出しも追加料金なし | 0 |
| KMS の `aws/ssm` の鍵 | 鍵は無料。リクエストは月 20,000 件まで無料枠（起動時に数件） | 0 |
| CloudFront（従量課金） | 無料枠：月 1TB の転送、1,000 万リクエスト | 0 |
| Route 53 のホストゾーン | 0.50 ドル/月（日割りにならない） | 0.5 ドル |
| Let's Encrypt | 無料 | 0 |
| EventBridge Scheduler | 月 1,400 万回まで無料枠（使うのは月 40 回ほど） | 0 |
| S3（止めている間のページ） | 保存は 1GB あたり月 0.025 ドル、GET は 1 万回あたり 0.0037 ドル。数 KB の HTML 1 つ。S3 から CloudFront への転送は無料 | 0.01 ドル未満 |
| ドメイン | TLD による。年額をカードで支払う（クレジットは使えない） | — |

合計は月 約 5.5 ドルと、別にドメインの年額。動いている時間は週 約 61 時間（平日 7:50〜20:00）で、月 約 264 時間として計算した。

請求には、別に消費税（10%）がかかる。月 約 6 ドルになる。

## 費用の予算（コンソールで作った）

想定外の費用に早く気づくため、AWS Budgets で予算を作っている。

| 予算 | 金額 | 知らせる条件 |
|---|---|---|
| bookkeeper の月の予算（コスト予算、毎月） | 10 ドル | 実際の費用が 100% を超えたとき、月末の予想が 100% を超えたとき、実際の費用が 300%（30 ドル）を超えたとき（メール） |

- 予算と通知は無料（[公式の料金](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/)、2026-12 に確認）。有料になることがある予算のアクション（自動で EC2 を止めるなど）と、定期レポートは使わない
- 金額は、いつもの月（約 6 ドル）より少し上にした。普段は通知が来ず、何か起きたときだけ届く。ドメインの年額を払う月は超えるが、理由が分かっているので気にしない
- アラートは、しきい値ごとに 1 か月に 1 回だけ届く。10 ドルを一度超えた月は、その後に費用が増えても知らせが来ないので、300%（30 ドル）のアラートも付けた。ドメインを払う月（約 24 ドル）でも届かず、届いたときは本当に何かが起きている
- 予算は知らせるだけで、費用を止めはしない。高いリソースを作れないようにする防ぎ方は、組織の SCP で行っている
- 判定は 1 日に数回なので、通知は超えてから数時間遅れることがある
- **例外として、コンソールで作った**。アプリの構成ではなく、アカウント全体の請求の見張りなので、アプリと一緒に作る・消すものではない。金額を deploy なしで変えやすく、通知先のメールアドレスをリポジトリに書かずに済む。同じ種類の、AWS が用意したゼロ支出の予算も、コンソールで作ったもの
- `cdk destroy` の後も消さずに残す。消し忘れの費用にも気づけるように

## 手順

人が Admin のプロファイル（`bookkeeper-dev`）で、自分のターミナルから実行する。Claude Code からの `cdk deploy`・`cdk destroy` は permissions で ask・deny にしている。

### 準備

- `aws sso login --sso-session bookkeeper`
- Docker Desktop を起動する（イメージのビルドに使う）
- AWS CLI 用の Session Manager プラグインを入れる（初回だけ。AWS の公式の手順に従う）
- ログインの設定のパラメータを作る（初回だけ。下）
- 秘密のヘッダーの値のパラメータを作る（初回だけ。下）
- `infra/cdk.json` の context の `bookkeeper:zoneName`（買ったドメイン）と `bookkeeper:hostedZoneId` が正しいことを確かめる

### ログインの設定のパラメータを作る（初回だけ）

値はコマンドに直接書かず、`(...)` でコマンドの結果を渡す。PowerShell の履歴には式だけが残り、値は残らない。パスワードは画面に表示されない形で 2 回入力する。応募書類に書くので、ほかで使っていない新しいもの（12 文字以上）にする。

```powershell
cd backend
aws ssm put-parameter --name /bookkeeper/auth/username --type String --value demo --profile bookkeeper-dev
aws ssm put-parameter --name /bookkeeper/auth/password-hash --type SecureString --value (uv run python -m app.auth hash) --profile bookkeeper-dev
aws ssm put-parameter --name /bookkeeper/auth/session-secret --type SecureString --value (uv run python -m app.auth secret) --profile bookkeeper-dev
```

値を変えるときは `--overwrite` を付ける。`session-secret` を変えると、全員がログアウトする（EC2 を作り直したときに反映される）。

### 秘密のヘッダーの値のパラメータを作る（初回だけ）

```powershell
cd backend
aws ssm put-parameter --name /bookkeeper/origin/verify-secret --type String --value (uv run python -m app.auth secret) --profile bookkeeper-dev
```

### 作る

```powershell
cd infra
npx cdk diff --profile bookkeeper-dev
npx cdk deploy --profile bookkeeper-dev
```

IAM やセキュリティグループを広げる変更があると、CDK が `Do you wish to deploy these changes (y/n)?` と確認する。`cdk diff` の内容と同じかを見てから `y` を押す。CloudFront を作るので、10 分以上かかる。

EC2 を作り直すたびに、Let's Encrypt の証明書を取り直す。Let's Encrypt には、同じ名前の証明書は 1 週間に 5 回までという制限がある。作り直しが続くときは気を付ける。

### CloudFront のキャッシュを消す

画面のキャッシュの設定を変えたあとなど、CloudFront に残った古いものを消したいときに使う。月 1,000 パスまで無料（`/*` は 1 パスと数える）。`<DistributionId>` は CloudFront のコンソールか `aws cloudfront list-distributions` で調べる。

```powershell
aws cloudfront create-invalidation --distribution-id <DistributionId> --paths "/*" --profile bookkeeper-dev
```

### 動かす時間

EventBridge Scheduler が、平日 7:50 に EC2 を起動し、20:00 に止める。時刻は `infra/lib/bookkeeper-stack.ts` の `START_SCHEDULE`・`STOP_SCHEDULE` で変える。

起動すると、EC2 が `origin.<ドメイン>` の A レコードを新しい IP に書き換え、コンテナ・nginx・証明書の更新のタイマーも自動で動き出す。開けるようになるまで数分かかる（予約を 7:50 にしているのはそのため）。データ（SQLite）は EBS のボリュームにあるので、止めても消えない。

時間外に使いたいときや、止める・起動するを試すときは、人が手で起動・停止する。手で起動したものは、次の 20:00（平日）に止まる。

```powershell
aws ec2 start-instances --instance-ids <InstanceId> --profile bookkeeper-dev
```

```powershell
aws ec2 stop-instances --instance-ids <InstanceId> --profile bookkeeper-dev
```

### 開く

`cdk deploy` は EC2 を作った時点で終わるが、中ではその後も数分、証明書の取得、Docker のインストール、イメージの取得、コンテナの起動が続く。少し待ってから、`cdk deploy` の最後に出る `Url`（`https://xxxx.cloudfront.net`）を開いて、ログインする。

うまく開けないとき（502 など）は、EC2 の起動ログを読み取り専用で確かめる。`ParameterNotFound` ならパラメータが足りない。certbot のエラーなら証明書が取れていない。ユーザーデータは最初の起動で 1 回だけ実行されるので、直したら EC2 を作り直す（destroy と deploy）。

```powershell
aws ec2 get-console-output --instance-id <InstanceId> --latest --profile bookkeeper-dev-readonly --query Output --output text
```

EC2 の中を直接見たいときは、`PortForwardCommand` で http://localhost:8000 をつなぐ（秘密のヘッダーがないので、`/api/health` 以外は 403 になる）。

### 消す

```powershell
npx cdk destroy --profile bookkeeper-dev
```

`cdk destroy` が消すのは CloudFormation が管理しているものだけ。次のものは残るので、別に消す。

- bootstrap の ECR リポジトリに置いたイメージ（`aws ecr batch-delete-image`）
- `BookkeeperStack` の Lambda のロググループ（`/aws/lambda/BookkeeperStack-...`、`aws logs delete-log-group`）。VPC の既定のセキュリティグループを空にするもの、S3 にページを置くもの、S3 を空にするもの
- `origin.<ドメイン>` の A レコード。もう使わない IP を指したままになり、その IP がほかの人に渡ると、ドメインの名前でその人のサーバーにつながってしまう。Route 53 のコンソールの、ホストゾーンのレコードの一覧から消す

消したあと、残り物がないかを確かめる。

```powershell
cd infra
npm run check:leftovers
```

`infra/scripts/check-leftovers.ts` が、読み取り専用のプロファイルで次のものを探す。見つかったら一覧を出して終了コード 1、なければ 0 で終わる。

- `BookkeeperStack` のスタック、EC2、パブリック IPv4（Elastic IP を含む）、NAT ゲートウェイ
- EBS ボリューム、EBS スナップショット、既定でない VPC
- bootstrap の ECR リポジトリのイメージ、`BookkeeperStack` の Lambda 関数とロググループ
- 止めている間のページの S3 バケット、ホストゾーンの `origin.` で始まる A レコード

bootstrap のもの（`CDKToolkit` スタック、S3 バケット、ECR のリポジトリ）、最初からある既定の VPC、SSM のパラメータ（無料で、次の deploy で使う）、ドメインとホストゾーン（続けて使う）は、残っていてよいものとして数えない。

スクリプトで見つけられないものもある。翌日以降に、管理アカウントの「コストと使用状況」でサービスごとの料金が 0 になっているかも確かめる。

## 公開前の点検（2026-12-10）

公開して応募書類に URL を書く前に、次のことを確かめた。構成を大きく変えたときは、もう一度確かめる。

| 点検 | 方法 | 結果 |
|---|---|---|
| EC2 に直接つながらない | `origin.<ドメイン>` と EC2 の IP の 443・80・8000・22 番に、外からつなぐ | どれもタイムアウト（セキュリティグループ） |
| HTTPS とセキュリティヘッダー | `curl -I` | `http://` は `https://` に 301。HSTS・`X-Frame-Options`・`X-Content-Type-Options`・`Referrer-Policy` が付く |
| ログインの試行回数の制限が CloudFront 経由でも効く | 存在しない ID で 6 回失敗させる | 6 回目が 429（利用者の IP ごとに数えている） |
| Cookie | コード（`backend/app/routers/auth.py`） | `HttpOnly`・`SameSite=Strict`・`Secure`・`__Host-` で始まる名前 |
| 秘密の値がリポジトリにない | 全履歴から、パスワードのハッシュ・AWS のアクセスキー・秘密鍵・`.env` などを探す | 見つからない |
| IAM が設計どおり | 読み取り専用のプロファイルで、EC2 と Scheduler のロールのポリシーを読む | 設計どおり（上の「構成」） |
| 依存ライブラリの既知の脆弱性 | `npm audit`・`pip-audit` | 下の「既知の制約」以外は、更新して解消 |
| 証明書の自動更新 | Session Manager で `certbot renew --dry-run`（試験用の環境なので回数の制限に数えない） | 人が確かめる |
| 毎朝の初期化 | 本を登録し、翌朝に 8 冊に戻っているかを見る | 人が確かめる |

### 既知の制約

- **利用者と CloudFront の間で、TLS 1.0・1.1 も受け付ける**。CloudFront の既定のドメイン（`*.cloudfront.net`）を使うと、最低のバージョンが TLS 1.0 に固定されて変えられない。上げるには独自ドメインと us-east-1 の証明書（ACM）が要り、組織の SCP（東京以外を拒否）とぶつかる。今のブラウザは TLS 1.2 以上でつなぐので、実際の危険は小さい。CloudFront から EC2 の間は TLS 1.2 以上に限っている
- **インフラの開発用の依存に、重大度「低」の指摘が 2 件残る**（aws-cdk-lib の中に同梱された minimatch）。aws-cdk-lib の最新版（2.278.0）でも残っていて、利用者側では直せない。`npm audit fix` は aws-cdk-lib を古い版に戻してしまうので使わない。deploy の作業の中だけで使い、公開している環境には含まれない
