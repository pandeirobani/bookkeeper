# AWS で動かす

BookKeeper を AWS の EC2 で動かす手順と、構成の判断をまとめる。構成は [infra/](../infra/) の CDK（TypeScript）で書いている。仕組み（permissions・IAM・SCP など）は [harness.md](harness.md) を参照。

いまは**公開しない検証用**の構成。インターネットからは一切つながらず、自分の PC から SSM のポートフォワーディングで開く。ログイン機能がないため、公開はログインと HTTPS をそろえてから行う。

## 構成

```
インターネット
   │（外向きの通信だけ。外からの接続は受け付けない）
 ┌─ VPC（ap-northeast-1a、パブリックサブネットだけ）────┐
 │  EC2 t4g.micro（Amazon Linux 2023、ARM）              │
 │   └ Docker でコンテナを起動（ECR からイメージを取得） │
 │  セキュリティグループ：受信ルールなし                  │
 └─────────────────────────────────────────┘
自分の PC ─SSM のポートフォワーディング─→ EC2 の 127.0.0.1:8000 → http://localhost:8000
```

| 判断 | 理由 |
|---|---|
| NAT ゲートウェイを使わない | 時間あたりの料金が高い（月 30 ドル以上）。EC2 をパブリックサブネットに置き、パブリック IPv4 で外（ECR・SSM・openBD）に出る |
| VPC エンドポイントを使わない | ECR と SSM で 4 つ以上必要で、パブリック IPv4 より高い。また openBD（AWS の外）には届かない |
| セキュリティグループの受信ルールなし | 外からは一切つながらない。SSH のポートも開けない |
| 接続は SSM の Session Manager | 鍵ファイルが不要。使える人を IAM（SSO）で決められ、接続の記録が CloudTrail に残る |
| コンテナのポートは EC2 の中の 127.0.0.1 にだけ出す | 万一セキュリティグループを開けても、コンテナには直接届かない |
| t4g（ARM・Graviton） | 同じ性能の x86 より安い。nano（0.5GB）では Docker と Python に足りない恐れがあるので micro |
| IMDSv2 必須、EBS 暗号化 | EC2 の基本のセキュリティ設定 |
| EC2 の IAM ロールは最小限 | SSM の接続（AmazonSSMManagedInstanceCore）と、bootstrap の ECR リポジトリからのイメージの取得だけ |
| AZ を明示する（ap-northeast-1a） | 省くと `cdk synth` のたびに AZ の一覧を AWS に問い合わせ、CI で失敗する |

これらの判断は、`infra/test/bookkeeper-stack.test.ts` のテストでも確かめている（NAT がない、受信ルールがない、インスタンスの種類が SCP で許可したもの、IMDSv2、暗号化、SSM の権限、管理者の権限がない、ポートが 127.0.0.1）。

## イメージ

`cdk deploy` のときに、ルートの `Dockerfile` から ARM 用のイメージをビルドし、bootstrap の ECR に置く。EC2 は起動時（ユーザーデータ）に ECR からイメージを取得して起動する。イメージが変わると EC2 を作り直す。

x86 の PC で ARM 用にビルドすると、Docker のエミュレーションで動くので遅い。フロントエンドのビルドの結果（HTML・JS・CSS）は CPU の種類に関係ないので、そのステージはビルドする PC の CPU のまま動かしている（`FROM --platform=$BUILDPLATFORM`）。これで 13 分ほどかかっていたビルドが 1 分半になった。

## 料金（東京、2026-12 に公式で確認）

| もの | 単価 | 24 時間ずっと動かすと（月） |
|---|---|---|
| EC2 t4g.micro | 0.0108 ドル/時 | 約 7.9 ドル |
| パブリック IPv4 | 0.005 ドル/時 | 約 3.7 ドル |
| EBS gp3 8GB | — | 1 ドル前後 |
| SSM Session Manager | EC2 なら追加料金なし | 0 |

ずっと動かすと月 12 ドル前後になり、予算（月 3 ドル）を超える。**検証する間だけ作り、終わったら消す。**

## 手順

人が Admin のプロファイル（`bookkeeper-dev`）で、自分のターミナルから実行する。Claude Code からの `cdk deploy`・`cdk destroy` は permissions で ask・deny にしている。

### 準備

- `aws sso login --sso-session bookkeeper`
- Docker Desktop を起動する（イメージのビルドに使う）
- AWS CLI 用の Session Manager プラグインを入れる（初回だけ。AWS の公式の手順に従う）

### 作る

```powershell
cd infra
npx cdk diff --profile bookkeeper-dev
npx cdk deploy --profile bookkeeper-dev
```

IAM やセキュリティグループを広げる変更があると、CDK が `Do you wish to deploy these changes (y/n)?` と確認する。`cdk diff` の内容と同じかを見てから `y` を押す。7 分ほどかかる。

### 開く

`cdk deploy` の最後に出る `PortForwardCommand` を実行し、ターミナルを開いたまま http://localhost:8000 を開く。手元の 8000 番を使うので、開発用の BookKeeper は止めておく。

```powershell
aws ssm start-session --target <InstanceId> --document-name AWS-StartPortForwardingSession --parameters portNumber=8000,localPortNumber=8000 --profile bookkeeper-dev
```

### 消す

```powershell
npx cdk destroy --profile bookkeeper-dev
```

`cdk destroy` が消すのは CloudFormation が管理しているものだけ。次のものは残るので、別に消す。

- bootstrap の ECR リポジトリに置いたイメージ（`aws ecr batch-delete-image`）
- VPC の既定のセキュリティグループを空にする Lambda のロググループ（`/aws/lambda/BookkeeperStack-CustomVpcRestrictDefaultSG...`、`aws logs delete-log-group`）

消したあと、残り物がないかを確かめる。

```powershell
cd infra
npm run check:leftovers
```

`infra/scripts/check-leftovers.ts` が、読み取り専用のプロファイルで次のものを探す。見つかったら一覧を出して終了コード 1、なければ 0 で終わる。

- `BookkeeperStack` のスタック、EC2、パブリック IPv4（Elastic IP を含む）、NAT ゲートウェイ
- EBS ボリューム、EBS スナップショット、既定でない VPC
- bootstrap の ECR リポジトリのイメージ、`BookkeeperStack` の Lambda 関数とロググループ

bootstrap のもの（`CDKToolkit` スタック、S3 バケット、ECR のリポジトリ）と、最初からある既定の VPC は、残っていてよいものとして数えない。

スクリプトで見つけられないものもある。翌日以降に、管理アカウントの「コストと使用状況」でサービスごとの料金が 0 になっているかも確かめる。
