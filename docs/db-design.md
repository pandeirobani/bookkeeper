# BookKeeper テーブル設計

## 前提
- DB: SQLite（ローカルで動かすため）
- 利用者は1人を想定（ユーザーテーブルは作らない）

## books（書誌情報）
ISBNからの自動取得、または手動入力で登録する。

| カラム | 型 | 制約 | 説明 |
|---|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT | |
| isbn | TEXT | UNIQUE | ISBN-13で統一して保存。ISBNのない本はNULL。そろえ方は [isbn.md](isbn.md) |
| title | TEXT | NOT NULL | 200文字まで |
| publisher | TEXT | | 100文字まで |
| published_date | TEXT | CHECK（YYYY・YYYY-MM・YYYY-MM-DD のどれか） | 日や月がわからない本もあるので、日付型でなく文字列。この形なら文字列のまま並べても日付の順になる |
| list_price | INTEGER | CHECK (list_price >= 0) | 定価（税込・円）。参考情報。取得できない場合はNULL |
| cover_image_url | TEXT | | http/httpsのURLのみ。2000文字まで |
| disposed_on | DATE | | 手放した日（売った・譲った・捨てたなど）。手元にある本はNULL |
| created_at | DATETIME | NOT NULL | |

## authors（著者）
| カラム | 型 | 制約 | 説明 |
|---|---|---|---|
| id | INTEGER | PK | |
| name | TEXT | NOT NULL, UNIQUE | 著者の名前。100文字まで |

## book_authors（本と著者の結び付き）
| カラム | 型 | 制約 | 説明 |
|---|---|---|---|
| book_id | INTEGER | PK, FK → books.id, ON DELETE CASCADE | |
| position | INTEGER | PK, CHECK (position >= 0) | 本の中での著者の並び順（0から） |
| author_id | INTEGER | FK → authors.id, NOT NULL | |

- 主キーは (book_id, position)。1冊の中で並び順が重ならない
- UNIQUE (book_id, author_id)：同じ本に同じ著者を2回入れない
- インデックス: author_id（著者から本を探すとき（著者の本の一覧、`GET /api/authors/{id}`）に使う。UNIQUE (book_id, author_id) の索引は book_id が先頭なので、著者からは使えない。使っていることは、SQLite の `EXPLAIN QUERY PLAN` でテストしている）
- 1冊の著者は20人まで

## purchases（購入記録）
| カラム | 型 | 制約 | 説明 |
|---|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT | |
| book_id | INTEGER | FK → books.id, NOT NULL, ON DELETE CASCADE | |
| purchased_on | DATE | NOT NULL | 購入日。月別集計に使う |
| amount | INTEGER | NOT NULL, CHECK (amount >= 0) | 実際に支払った金額（税込・円） |
| store | TEXT | | 購入店（任意）。100文字まで |
| memo | TEXT | | 500文字まで |
| created_at | DATETIME | NOT NULL | |

インデックス: purchased_on, book_id

## reading_records（読書記録）
| カラム | 型 | 制約 | 説明 |
|---|---|---|---|
| id | INTEGER | PK | |
| book_id | INTEGER | FK → books.id, NOT NULL, UNIQUE, ON DELETE CASCADE | 1冊につき1記録 |
| status | TEXT | NOT NULL, 'unread' / 'reading' / 'finished' | |
| started_at | DATE | | |
| finished_at | DATE | | |
| memo | TEXT | | 500文字まで |

## リレーション
- books N : M authors（book_authors を通す）
- books 1 : 1 reading_records
- books 1 : 0..N purchases

## 設計判断のメモ
- 著者は、はじめ books.author にカンマ区切りの文字列で入れていたが、表を分けた（第1正規形にした）
  - 1つの列に複数の値を入れると、「この著者の本」を正確に探す・著者ごとに集計する、ができない（部分一致で探すと、ほかの人の名前の一部にも当たる）
  - 名前にカンマを含む人（`Martin Luther King, Jr.` など）を、人の区切りと見分けられない
  - 1冊に何人でも入るので、本と著者は多対多。結び付きの表 book_authors に並び順も持たせる
- 同じ名前は同じ著者とみなす。同姓同名の別人は区別できない（openBD にも人を見分ける ID がない）
- 役割（著者・訳者・イラストなど）は持たない。openBD ではほとんど空で取れないため（[openbd.md](openbd.md)）。持つ場合は book_authors の列にする
- どの本にも結び付かなくなった著者（本を削除した、著者を書き換えたなど）は、同じ処理の中で消す
- 一覧などで本ごとに著者を読みに行くと、本の数だけ SQL が走る（N+1）。読んだ本の分の著者を、まとめて1回で読む（SQLAlchemy の selectin）
- 書誌情報（books）と読書記録（reading_records）は 1:1 だが、表を分けている
  - 性質が違う。books は本そのものの事実（だれが読んでも同じ。多くは openBD から取る）、reading_records は自分がその本をどう読んだかの記録
  - 書き換える場面が違う。books は登録・編集の画面で、書誌情報をまとめて置き換える（PUT）。reading_records は詳細の画面で、状態・日付・メモだけを何度も書き換える。表が分かれていると、片方の更新がもう片方の列に触れない
  - 再読（同じ本を2回読む）を記録したくなったら、book_id の UNIQUE を外すだけで 1:N にできる。books の列にしていると、表を分け直すことになる
  - 1つの表にまとめた場合の利点は、一覧で JOIN が要らないこと。本の一覧では、読書状態を外部結合（LEFT OUTER JOIN）で1回の SQL で読むので、この差は小さいと判断した
  - はじめは「ISBN から取得し直しても記録が消えないように」を理由にしていたが、取得し直しても書き換えるのは書誌情報の列だけなので、1つの表でも記録は消えない。理由としては弱かったので、上のとおり書き直した
- 本を登録すると、同じトランザクションで読書記録（未読）も作る。そのため、API から登録した本には読書記録が必ずある
  - 1:1 を「必ずある」にする制約は SQLite では書けない（books から reading_records への外部キーにすると、本を作る前に記録が要る）。アプリで作り、DB は「1冊に2つ以上作らない」（UNIQUE）だけを守る
  - DB を直接変更して記録がない本も、一覧からは消えないよう外部結合で読み、読書状態を空（null）にする。記録の取得・更新は 404 にする
- 出版日は、はじめ 100 文字までの自由な文字列だった（`2024/5/10` も `1990.4` も入った）。並べ替えや年での絞り込みができないので、形を YYYY・YYYY-MM・YYYY-MM-DD の3つにそろえた
  - 年・月・日の3つの整数の列に分ける案もあったが、表示・入力・API がすべて変わるわりに得るものが少ないので、文字列のまま形をそろえた
  - 入力では `2024/5/10`・`2024年5月`・全角の数字なども受け付け、保存する形に直す。ありえない日付（13月、2月30日など）は受け付けない（app/published_date.py）
  - DB でも CHECK 制約（GLOB）で形を守る。月や日の範囲まではDBでは確かめない
  - 前からある値は、マイグレーションで形を直した。直せない値は NULL にした
- 価格は円単位の整数で保存する（小数の丸め誤差を避けるため）
- created_at はUTCで保存し、APIでは末尾に Z を付けたISO 8601形式（例: 2026-10-12T03:00:00Z）で返す
  - SQLiteの CURRENT_TIMESTAMP はUTCだが、タイムゾーンなしで返すとブラウザがローカル時刻と解釈してずれるため
- 価格はAPIで取得できないことがあるためNULLを許可する
- 書籍費は purchases.amount で集計する。books.list_price は定価で、実際の支払額とは一致しないため集計には使わない
- 同じ本を複数回買うことがあるため、購入記録は books と 1:N で分けた
- 図書館で借りた本やもらった本も登録できるよう、購入記録が0件の本を許可する
- 本の削除は「登録ミスの取り消し」のための操作とし、読書記録と購入記録も一緒に削除する（ON DELETE CASCADE）
  - 削除した本の購入額は書籍費の集計からも消え、過去の月の集計が変わる。そのため画面では、削除の前に購入記録の件数と合計金額を示して確認を取る
  - SQLiteでは接続ごとに `PRAGMA foreign_keys=ON` を設定しないと外部キー制約が効かない点に注意
- 本を手放したときは削除せず、books.disposed_on に手放した日を記録する
  - 支出の集計のために、購入記録を本とつないだまま残すため。何の本に使ったお金かもわかる
  - 読書記録も残る
  - 手放した本をもう一度買ったときは、disposed_on をNULLに戻す
    - 購入記録の追加で、購入日が disposed_on より後なら、サーバーが自動でNULLに戻す
    - 購入日が disposed_on と同じ日か前なら戻さない。手放す前の購入を後から記録することがあるため。同じ日は買い直しか区別できないので、戻さない側に倒す
    - 購入記録の更新・削除では戻さない。日付の修正で手元の状態が変わるとわかりにくく、削除しても元の disposed_on は復元できないため
    - 自動で戻らない場合は、利用者が手放した日の設定API（PUT /api/books/{book_id}/disposal）でNULLに戻す
  - disposed_on は書誌情報ではないが、1冊に1つの値なので books に置く。書誌情報の更新（ISBNからの再取得を含む）では変更しない
- ISBNのない本（同人誌・古い本など）を手動で登録できるよう、isbn はNULLを許可する
  - SQLiteのUNIQUE制約は複数のNULLを許すため、ISBNのない本が複数あっても問題ない
  - 空文字はNULLに変換して保存する（空文字同士がUNIQUE違反になるのを防ぐため）
- 文字列の長さの上限（表の「〇文字まで」）とURLの形式は、DBの制約ではなくAPIの入力値検証でチェックする
  - SQLiteは VARCHAR(n) と書いても長さを制限しない。制限するには CHECK (length(列) <= n) が必要になるが、SQLiteを使うアプリでそこまでするのは一般的でない
  - 書き込みはAPIを通るだけなので、APIの検証で十分と判断した
  - そのため、APIを通らない書き込み（マイグレーションやDBの直接変更）では上限を超える値も入りうる
  - 前後の空白を取り除いた後の文字数で数える。日本語も英数字も1文字は1文字
