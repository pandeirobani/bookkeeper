# BookKeeper

ISBNから書誌情報を取得できる読書管理・書籍費の記録アプリ。  
ローカル環境で動かすのが基本。ISBNから書誌情報を取得する処理以外は、ローカル環境で完結して動く。  
ネットにつながっていなくても、書誌情報を手動入力することで利用できる。  
あわせて、AWS 上でも動かせるようにする（就職活動用のポートフォリオとして。AWS の学習も兼ねる）。AWS 対応のためにローカルでの動作を壊さないこと。

## 技術スタック
- バックエンド：Python / FastAPI / SQLAlchemy / Alembic / SQLite
- 依存関係管理：uv
- フロントエンド：React / TypeScript / Vite
  - ルーティング：React Router
  - スタイル：CSS Modules（外部のCSSフレームワーク・フォント・CDNは使わない）
  - データ取得：fetch の薄いラッパーとカスタムフック（データ取得ライブラリは使わない）
  - 応答の検証：zod（API の応答の形を確かめる。データ取得ライブラリではない）
- パッケージ管理（フロントエンド）：npm
- テスト：pytest、Vitest + Testing Library
- インフラ：AWS CDK（TypeScript）。テストは Vitest、lint と整形は frontend と同じ ESLint と Prettier

## ディレクトリ構成
- backend/：FastAPI アプリ
- frontend/：React アプリ
- infra/：AWS の構成（CDK）
- Dockerfile（ルート）：本番用のイメージ（フロントエンドとバックエンドを 1 つにまとめる）。開発用は docker-compose.yml

## ルール
- 型ヒントを必ず付ける。TypeScript では any を使わない
- 新しい機能には必ずテストを書く
- 外部APIを呼ぶ処理はテストでモックに差し替える
- 実装前に作業計画を提示し、承認を得てから実装する
- 変更は小さな単位で行う
- 変更はすべてブランチを作って PR で入れる（main はルールセットで保護されていて、直接 push できない。CI の成功がマージの条件）
- コミット前に整形・静的解析を通す
  - backend：`uv run ruff check .` / `uv run ruff format .`
  - frontend と infra：`npm run lint` / `npm run typecheck` / `npm run format`
- hooks・CI・permissions などの仕組みは docs/harness.md にまとめている。仕組みを変えたら docs/harness.md も更新する

## データベース
- テーブル設計は docs/db-design.md に従うこと
- 設計を変更する必要がある場合は、実装前に提案して確認を取ること

## ISBNからの書誌情報の取得
- 取得元は openBD。応答の変換は docs/openbd.md の「このアプリでの変換のしかた」に従うこと
- 変換を変える必要がある場合は、実装前に提案して確認を取ること

## ログイン
- 公開する環境だけで使う（設定したときだけ有効）。手元はログインなしのまま。仕組みは docs/auth.md
- パスワード・ハッシュ・鍵の値は、コードやリポジトリに書かない

## AWS
- リソースは AWS Organizations のメンバーアカウント bookkeeper-dev の、東京リージョン（ap-northeast-1）にだけ作る。管理アカウントには作らない
- Claude が AWS を調べる・読むときは、AWS の MCP サーバー（`aws`）を使う。プロファイルは `bookkeeper-dev-readonly`（読み取り専用）
- リソースはコンソールで手作業では作らず、infra/ の CDK で書く
- 構成・料金・作る／消す手順は docs/aws.md にまとめている。`cdk destroy` で消えないもの（ECR のイメージ、Lambda のロググループ）も消す
- リソースの作成・変更・削除は、人の許可を得てから、`bookkeeper-dev`（管理者）のプロファイルで行う。Claude はこのプロファイルを自分の判断で使わない
- アクセスキーなどの長期の認証情報は使わない。認証は IAM Identity Center（`aws sso login --sso-session bookkeeper`）で行う
- 費用がかかる、または無料枠に影響する作業を案内・実行する前に、公式の料金ページで確かめて説明する
- 検証のために作ったリソースは、検証が終わったら消す
