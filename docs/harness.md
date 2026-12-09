# ハーネス（AI を仕組みで支える工夫）

BookKeeper は Claude Code で開発している。AI への指示（[CLAUDE.md](../CLAUDE.md)）だけに頼らず、ルールを破れない・破ってもすぐ見つかる仕組みを重ねている。このページでは、その部品と、それぞれが何を防ぐかをまとめる。

## 全体の流れ

```
Claude が編集 → [1. 自動整形] → Claude がコミット → [2. コミット前のチェック]
→ PR → [3. CI] → [4. ルールセット：CI が通らないとマージできない] → main
```

| 部品 | 置き場所 | 層 | 見張る範囲 | 防ぐこと |
|---|---|---|---|---|
| 指示 | `CLAUDE.md` | 指示 | Claude | 技術スタックやルールの思い違い（守るかは AI 次第） |
| 1. 自動整形 | `.claude/hooks/format_file.py` | 自動修正 | Claude の編集 | 整形の崩れ |
| 2. コミット前のチェック | `.claude/hooks/check_before_commit.py` | 強制 | Claude のコミット | 静的解析・整形のエラーのあるコミット |
| 3. CI | `.github/workflows/ci.yml` | 検出 | すべての PR と main への push | 静的解析・型・整形のエラー、テストの失敗 |
| 4. ルールセット | GitHub の設定（protect-main） | 強制 | main へのすべての変更 | CI を通らない変更、main への直接の push、履歴の書き換え |
| 5A. AWS の permissions | `.claude/settings.json` | 強制（すり抜けはありうる） | Claude の AWS CLI・CDK のコマンド | 削除の実行、確認なしの AWS 操作 |
| 5B. IAM の最小権限 | IAM Identity Center の許可セット | 強制 | Claude が使う AWS のプロファイル | AWS のリソースの作成・変更・削除 |
| 6. AWS の MCP の設定 | `.mcp.json`、`.claude/settings.json`、Admin の許可セット | 強制 | Claude の AWS MCP のツール | 東京以外での操作、Admin での MCP 経由の操作、確認なしの API 呼び出し |
| 7. IaC（CDK） | `infra/` | 検出（CI）・強制（permissions） | AWS のリソースの構成 | 手作業による記録のない変更、消し忘れ、確認なしのデプロイ |

層の意味：

- **指示**：「こうしてほしい」と伝える。破られることがある
- **自動修正**：破られても、仕組みがその場で直す
- **検出**：破られたことを見つけて知らせる。止めはしない
- **強制**：破る操作そのものを拒否する

1・2 は Claude にだけ効き、手元ですぐに直せる。3・4 は人の変更にも効く。どれか 1 つをすり抜けても、次の層で止まるように重ねている。

## 1. 自動整形（PostToolUse フック）

Claude がファイルを編集・作成した**直後**に、Claude Code がフックを実行する（[.claude/settings.json](../.claude/settings.json) の `PostToolUse`）。

- `backend/` の `.py` は `ruff format`、`frontend/` と `infra/` の Prettier が扱うファイルは `prettier --write` で整形する
- 整形に失敗しても、編集は止めない（いつも終了コード 0）

フックは AI ではなく Claude Code 自身が実行する。そのため、Claude が整形を忘れることがない。

## 2. コミット前のチェック（PreToolUse フック）

Claude が Bash か PowerShell のコマンドを実行する**直前**に、Claude Code がフックを実行する（`PreToolUse`）。

- コマンドに `git commit` が含まれるときだけ動く
- 変更のあるフォルダのチェックだけを実行する
  - backend：`ruff check`、`ruff format --check`
  - frontend と infra：`npm run lint`、`npm run typecheck`、`npm run format:check`
- 失敗したら終了コード 2 で終わり、コミットを止める。標準エラーの内容は Claude に渡るので、Claude が直してやり直せる
- テストは時間がかかるので、ここでは実行せず CI に任せる

### フックの終了コード

| 終了コード | ツール（コミットなど）の実行 |
|---|---|
| 0 | そのまま実行される |
| 2 | **止められる**。標準エラーの内容が Claude に渡る |
| それ以外 | **そのまま実行される**（エラーが表示されるだけ） |

フックのプログラム自体が想定外のエラーで落ちると、終了コードは 1 になり、チェックなしでコミットが通ってしまう。そこで、想定外のエラーのときも終了コード 2 で止めるようにした（フェイルクローズ）。見張りの仕組みは、壊れたときに安全側に倒れるようにする。

## 3. CI（GitHub Actions）

PR を作る・更新するときと、main に push されたときに、GitHub のサーバーで実行する。backend、frontend、infra、docker を並行して実行する。

- backend：`uv sync --locked`、`ruff check`、`ruff format --check`、`pytest`
- frontend：`npm ci`、`lint`、`typecheck`、`format:check`、`vitest run`
- infra：`npm ci`、`lint`、`typecheck`、`format:check`、`vitest run`、`cdk synth`
- docker：本番用のイメージをビルドして起動し、ヘルスチェック、画面と API の応答、root ではないユーザーで動いていることを確かめる。ログインについては、設定がなければ起動しないこと、ログインしていなければ 401、CSRF 対策のヘッダーがなければ 403、ログインすれば API を使えることを確かめる。デモ環境の設定（`DEMO_RESET_ON_START=true`）で起動し、サンプルの本が入っていること、本を足しても再起動すると初期化されることも確かめる。確認用のパスワードと鍵は、CI の中でその場限りに作る（[auth.md](auth.md)）

設定の判断：

- `uv sync --locked` と `npm ci` で、ロックファイルのとおりに依存関係を入れる。「手元では動くのに、ほかの環境では動かない」を防ぐ
- `npm test` は変更を見張り続けて終わらないので、1 回だけ実行する `vitest run` を使う
- ワークフローの権限は `contents: read` だけにする。書き込みの権限を与えない
- 同じブランチで新しい実行が始まったら、古い実行を止める（`concurrency`）

## 4. main のルールセット

GitHub のリポジトリの設定（Settings → Rules → Rulesets）で、main に `protect-main` を付けている。

- PR を通さない変更を禁止する（承認は 0 件。1 人で開発していて、自分の PR は自分で承認できないため）
- CI の `backend`、`frontend`、`infra`、`docker` が成功しないとマージできない
- main の削除と force push を禁止する
- 例外（Bypass list）は付けない。Claude もユーザーの GitHub の認証で push するので、管理者に例外を付けると Claude にも効いてしまうため

このため、小さな修正やドキュメントの変更も、ブランチを作って PR を通す。

## 5. AWS の操作の柵

Claude もこの PC で AWS CLI を実行できる。AWS を壊されないように、2 つの層を重ねている。

### 層B：IAM の最小権限（AWS 側で強制）

IAM Identity Center で、ユーザーに bookkeeper-dev の許可セットを 2 つ割り当てている。

| CLI のプロファイル | 許可セット | 使う人 |
|---|---|---|
| `bookkeeper-dev-readonly` | ReadOnlyAccess | Claude（ふだん）、人 |
| `bookkeeper-dev` | AdministratorAccess | 人。作成・変更（`cdk deploy` など）のときだけ |

- [.claude/settings.json](../.claude/settings.json) の `env` で `AWS_PROFILE=bookkeeper-dev-readonly` にしている。Claude のコマンドは、何も指定しなければ読み取り専用になる
- ReadOnly のロールで作成を試すと、AWS が `UnauthorizedOperation` で拒否する。コマンドの書き方では回避できない、本当の柵はここ
- ReadOnlyAccess でも、S3 のファイルの中身などのデータは読める。秘密の情報を置くときは、Claude に読ませてよいかを改めて考える
- 料金の事故（東京以外・高いリソース）は、別に組織の SCP で防いでいる。SCP はアカウント全体の上限で、権限を与えはしない。実際にできることは、SCP と IAM の両方で許可されたものだけ

### 層A：Claude Code の permissions（実行前に止める・確かめる）

| 区分 | 対象 | 動き |
|---|---|---|
| deny | `aws ... delete-*`、`aws ... terminate-*`、`aws s3 rm`、`aws s3 rb`、`cdk destroy` | Claude は実行できない |
| ask | ほかの `aws ...`、`cdk ...` | 実行の前に、人に許可を求める |

- Bash と PowerShell の両方に同じルールを付けている（片方だけだと、もう片方ですり抜けられる）
- 判定は deny → ask → allow の順で、先に当たったものが勝つ。`&&` などでつないだコマンドも、1 つずつ判定される。auto モードでも ask と deny は効く
- 許可を求められたら、`--profile bookkeeper-dev`（Admin）が付いていないかを見る
- permissions はコマンドの文字列を見るだけなので、`bash -c '...'` や SDK を使うと回避できる。公式のドキュメントにも「安全の境界ではない」とある。だから層B と重ねている

## 6. AWS の MCP サーバー（Agent Toolkit for AWS）

Claude が AWS のドキュメントを調べたり、AWS の状態を読んだりできるように、AWS の MCP サーバーをつないでいる。

```
Claude Code ─(MCP)→ 手元のプロキシ（mcp-proxy-for-aws）─(SigV4 の署名)→ AWS MCP Server ─→ AWS
```

公式のプラグイン（`aws-core`）は使わず、[.mcp.json](../.mcp.json) に自分で設定を書いている。プラグインのままでは、次の 2 点が柵と合わないため。

- 接続先とリージョンが us-east-1 になる。組織の SCP で東京以外を拒否しているので、操作が拒否される
- どのプロファイルを使うかが、設定に書かれていない

自分で書いた設定では、次のようにしている。

- 接続先とリージョンは東京（`aws-mcp.ap-northeast-1.api.aws`、`--region`、`AWS_REGION`）
- プロファイルは `bookkeeper-dev-readonly` と明示する
- プロキシの版を固定する（`mcp-proxy-for-aws@2.0.0`）
- 利用状況の送信を止める（`--disable-telemetry`）

### ツールと permissions

| ツール | AWS 側の印（readOnlyHint） | permissions |
|---|---|---|
| `search_documentation`、`read_documentation`、`retrieve_skill`、`list_regions`、`get_regional_availability`、`get_tasks` | 読み取り専用 | allow |
| `run_script`（AWS の API を呼ぶ Python を、AWS 側の実行環境で動かす） | 書き込みがありうる | ask |
| `get_presigned_url`（S3 のファイルをやり取りする URL を作る） | 書き込みがありうる | ask |

### IAM の条件キーで、Admin を MCP から使えなくする

AdministratorAccess の許可セットに、次のインラインポリシーを付けている。

```json
{
  "Sid": "DenyAllActionsViaMCP",
  "Effect": "Deny",
  "Action": "*",
  "Resource": "*",
  "Condition": { "Bool": { "aws:ViaAWSMCPService": "true" } }
}
```

- `aws:ViaAWSMCPService` は、リクエストが AWS の管理する MCP サーバーを通ってきたときに true になる（AWS MCP Server に限るなら `aws:CalledViaAWSMCP` を使う）
- 明示的な Deny は、どの Allow よりも強い。万一 MCP の設定が Admin のプロファイルに書き換えられても、MCP からは何もできない
- 人がコンソールや CLI から Admin を使うときは MCP を通らないので、影響しない
- readonly のロールには付けていない。MCP から読み取りはできるようにするため

### 確かめたこと

- `search_documentation` は、確認なしで動いた
- `run_script` で `GetCallerIdentity` と `DescribeVpcs` を実行すると、許可を求められ、ReadOnly のロールで読めた
- `run_script` で `CreateSecurityGroup`（`DryRun`）を実行すると、AWS が `UnauthorizedOperation` で拒否した

### SSO のログインが切れたとき

SSO のログインは一定の時間で切れる。切れると MCP サーバーは「Connection closed」とだけ表示し、ツールの一覧を取れなくなる。原因がわかりにくいので注意する。

1. `aws sso login --sso-session bookkeeper` でログインし直す
2. Claude Code の `/mcp` で `aws` を再接続する

## 7. IaC（CDK）

AWS のリソースは、コンソールで手作業では作らず、[infra/](../infra/) の CDK（TypeScript）で書く。CDK のコードは CloudFormation のテンプレートに変換され（`cdk synth`）、CloudFormation が AWS に反映する（`cdk deploy`）。

- 構成がコードとして Git に残り、PR でレビューでき、CI でチェックできる
- 検証が終わったら `cdk destroy` でまとめて消せる。消し忘れによる料金を防ぐ
- スタックのリージョンは東京に固定している（`infra/bin/bookkeeper.ts`）
- CDK のバージョン情報（`versionReporting`）と CLI の利用状況（`cli-telemetry`）の送信は止めている

### ハーネスとの関係

| 部品 | infra/ での動き |
|---|---|
| 自動整形の hook | `.ts` などを Prettier で整形する（`node_modules` と `cdk.out` は除く） |
| コミット前のチェック | `lint`、`typecheck`、`format:check` |
| CI（`infra` ジョブ） | 上に加えて、テスト（Vitest）と `cdk synth`。`cdk synth` は AWS に接続しない |
| permissions | `cdk`、`npx cdk`、`npm run cdk` を ask、その `destroy` を deny |

`npm run cdk` は、package.json の `"cdk": "cdk"` を通して CDK を動かせる。`npx cdk` だけを ask にしていたら、`npm run cdk -- deploy` で ask を通らずにデプロイできてしまう。同じことをする別の入口がないかを、柵を作るたびに確かめる。

### 構成のテスト

`infra/test/bookkeeper-stack.test.ts` で、柵にあたる設定を確かめている。うっかり構成を変えて柵を外すと、CI（`infra` ジョブ）が止める。

- NAT ゲートウェイがない（料金）、受信は CloudFront のプレフィックスリストからの 443 番だけ
- インスタンスの種類が、組織の SCP で許可したもの
- IMDSv2 が必須、EBS が暗号化されている
- EC2 の IAM ロールに SSM の権限があり、管理者の権限がない
- コンテナのポートを EC2 の中の 127.0.0.1 にだけ出している
- Route 53 は `_acme-challenge` の TXT レコードと、`origin.<ドメイン>` の A レコードの UPSERT だけを書き換えられる。CloudFront からオリジンへは HTTPS で、秘密のヘッダーの値はテンプレートに書かない
- EventBridge Scheduler のロールは、この EC2 1 台の起動と停止だけができる。止めている間のページの S3 は公開しない

構成と手順は [aws.md](aws.md) を参照。

### 残り物の確認スクリプト

`npm run check:leftovers`（`infra/scripts/check-leftovers.ts`）は、中で AWS CLI を呼ぶ。コマンドの文字列は `npm run ...` なので、permissions の `aws *` の ask には当たらない。それでも安全なのは、スクリプトの中でプロファイルを `bookkeeper-dev-readonly` に固定していて、書き込みは IAM が拒否するから。permissions だけに頼らず、IAM で守る例になっている。

### cdk bootstrap

`cdk bootstrap` は、CDK がデプロイに使う置き場（S3 バケット、ECR リポジトリ、IAM ロール、SSM パラメータ）を、アカウントとリージョンごとに 1 回だけ作る。`CDKToolkit` というスタックにまとまる。bookkeeper-dev の東京で、人が Admin のプロファイルで実行した。

- S3 バケットの暗号化は AWS 管理キー（鍵の料金なし）。`--bootstrap-customer-key` を付けると月 1 ドルの鍵ができるので付けない
- S3 の公開ブロックは有効。ほかのアカウントは信頼しない
- CloudFormation が使うロール（`CloudFormationExecutionRole`）には、既定で AdministratorAccess が付く。「CDK でデプロイできる人は、実質的に何でも作れる」ということ。権限は `--cloudformation-execution-policies` で絞れる。いまは既定のままにして、`cdk deploy` を ask で必ず人が確かめ、SCP で場所と大きさを縛っている

## 作るときに学んだこと

- **PreToolUse はコマンドの実行前に動く。** 「エラーのあるファイルを作る」と「コミットする」を 1 つのコマンドにしてテストしたら、フックの時点ではファイルがなく、コミットが通った。フックは正しく、テストの手順が誤っていた。フックがいつ・何を見ているかを正確に押さえる必要がある
- **Windows では文字コードに気をつける。** Claude Code はフックに UTF-8 の JSON を渡すが、Windows の Python の既定は cp932。日本語が文字化けしたので、フックでは標準入力と標準エラーを UTF-8 で読み書きする
- **Windows では `npm` と `npx` が `.cmd` なので、** `subprocess.run` ではシェル経由で実行する
- **.gitignore の巻き込みに気をつける。** ルートの `.gitignore` にある Python 用の `lib/` が、CDK の `infra/lib/` まで除外していた。気づかずに push すると、手元では動くのに CI では「ファイルがない」と落ちる。`git status` で、コミットに入るはずのファイルが入っているかを確かめる
- **アクションの版を確かめる。** `astral-sh/setup-uv` は `v10` のような短い版の指定を用意していないので、`v10.4.2` のように細かく指定している

## 限界

- フック（1・2）は、Claude Code を通した操作にしか効かない。人が自分のターミナルでコミットした場合は動かない。これは CI とルールセット（3・4）で補う
- コミット前のチェックは、コマンドの文字列から `git commit` を探している。エイリアスやスクリプトを通したコミットは見逃すことがある。これも CI とルールセットで補う
- CI はテストが通ることを確かめるが、テストのない部分の誤りは見つけられない。テストを書くことは、引き続き CLAUDE.md のルール（指示の層）に頼っている
