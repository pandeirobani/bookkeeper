"""APIの入出力スキーマ

リクエストは extra="forbid" で知らない項目を422にする。
PUTは丸ごと置き換えるので、項目名の打ち間違いを黙って無視すると値が消えるため。
"""

from datetime import UTC, date, datetime
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.isbn import normalize_isbn
from app.published_date import normalize_published_date

# 金額（円）の上限。SQLiteの整数の範囲を超えて500になるのを防ぐため、
# 高価な古書なども記録できる程度に余裕を持たせて決めた
MAX_PRICE = 10_000_000

# 書誌情報の文字数の上限
MAX_TITLE_LENGTH = 200
# 著者1人の名前の文字数と、1冊の著者の人数の上限
MAX_AUTHOR_NAME_LENGTH = 100
MAX_AUTHORS = 20
MAX_PUBLISHER_LENGTH = 100
# ブラウザやサーバーが一般的に扱えるURLの長さに合わせた
MAX_COVER_IMAGE_URL_LENGTH = 2000

# 購入記録・読書記録の文字数の上限。メモは購入記録と読書記録で共通
MAX_STORE_LENGTH = 100
MAX_MEMO_LENGTH = 500


def _blank_to_none(value: str | None) -> str | None:
    """前後の空白を取り除き、空文字はNULLにする"""
    if value is None:
        return None
    value = value.strip()
    return value or None


def _check_max_length(value: str | None, max_length: int, label: str) -> str | None:
    """文字数が上限を超えていれば日本語のメッセージで422にする。

    Field(max_length=...) は英語の固定メッセージになるので、自前で検証する。
    保存する値で判定するよう、前後の空白を取り除いた後に呼ぶ
    """
    if value is not None and len(value) > max_length:
        raise ValueError(f"{label}は{max_length}文字以内で入力してください")
    return value


def _validate_author_names(names: list[str]) -> list[str]:
    """著者の名前の並びを検証し、前後の空白を取り除いて返す。並び順は保つ"""
    if len(names) > MAX_AUTHORS:
        raise ValueError(f"著者は{MAX_AUTHORS}人以内で入力してください")
    stripped = [name.strip() for name in names]
    if any(name == "" for name in stripped):
        raise ValueError("著者の名前を入力してください")
    for name in stripped:
        _check_max_length(name, MAX_AUTHOR_NAME_LENGTH, "著者の名前")
    if len(set(stripped)) != len(stripped):
        raise ValueError("同じ著者が2回入っています")
    return stripped


def _assume_utc(value: datetime) -> datetime:
    """タイムゾーンのない日時をUTCとして扱う"""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


# SQLiteの CURRENT_TIMESTAMP はUTCだが、読み込むとタイムゾーンのない日時になる。
# そのまま返すとブラウザがローカル時刻と解釈してずれるので、
# UTCとして末尾に Z を付けて返す
UtcDatetime = Annotated[datetime, AfterValidator(_assume_utc)]


def is_http_url(value: str) -> bool:
    """スキームが http か https で、ホスト名があるURLかどうか。

    画面で <img src> に入れる値なので、javascript: や data: などを保存させない。
    HttpUrl 型は保存する値を書き換える（末尾に / を足すなど）ので使わない
    """
    try:
        url = urlsplit(value)
    except ValueError:  # 閉じていない [ など、URLとして解釈できない
        return False
    # urlsplit はスキームを小文字にするので、HTTPS:// も通る
    return url.scheme in ("http", "https") and bool(url.hostname)


class BookCreate(BaseModel):
    """書籍登録のリクエスト"""

    model_config = ConfigDict(extra="forbid")

    isbn: str | None = None
    title: str
    # 著者の名前を並び順どおりに。著者のいない本は空の配列
    authors: list[str] = Field(default_factory=list)
    publisher: str | None = None
    published_date: str | None = None
    list_price: int | None = Field(default=None, ge=0, le=MAX_PRICE)
    cover_image_url: str | None = None

    @field_validator("isbn")
    @classmethod
    def _normalize_isbn(cls, value: str | None) -> str | None:
        # InvalidIsbnError は ValueError のサブクラスなので 422 になる
        return normalize_isbn(value)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        value = value.strip()
        if value == "":
            raise ValueError("書名を入力してください")
        _check_max_length(value, MAX_TITLE_LENGTH, "書名")
        return value

    @field_validator("authors", mode="before")
    @classmethod
    def _null_authors_to_empty(cls, value: object) -> object:
        # 著者のない本は、空の配列でも null でも受け付ける
        return [] if value is None else value

    @field_validator("authors")
    @classmethod
    def _validate_authors(cls, value: list[str]) -> list[str]:
        return _validate_author_names(value)

    @field_validator("publisher")
    @classmethod
    def _validate_publisher(cls, value: str | None) -> str | None:
        return _check_max_length(_blank_to_none(value), MAX_PUBLISHER_LENGTH, "出版社")

    @field_validator("published_date")
    @classmethod
    def _validate_published_date(cls, value: str | None) -> str | None:
        value = _blank_to_none(value)
        if value is None:
            return None
        try:
            return normalize_published_date(value)
        except ValueError:
            raise ValueError(
                "出版日は 2024-05-10、2024-05、2024 のような形で入力してください"
            ) from None

    @field_validator("cover_image_url")
    @classmethod
    def _validate_cover_image_url(cls, value: str | None) -> str | None:
        value = _check_max_length(
            _blank_to_none(value), MAX_COVER_IMAGE_URL_LENGTH, "表紙画像のURL"
        )
        if value is not None and not is_http_url(value):
            raise ValueError(
                "表紙画像のURLは http:// または https:// で始まるURLを入力してください"
            )
        return value


class BookDisposalUpdate(BaseModel):
    """手放した日の設定・解除のリクエスト。NULLで手元に戻す"""

    model_config = ConfigDict(extra="forbid")

    # 送り忘れで手元に戻ってしまわないよう、NULLでも省略は許さない
    disposed_on: date | None


class AuthorResponse(BaseModel):
    """著者。画面から「この著者の本」に移れるよう、名前に ID を添える"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class BookResponse(BaseModel):
    """書籍のレスポンス"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    isbn: str | None
    title: str
    # 送るとき（BookCreate）は名前の配列、返すときは ID と名前の組の配列。
    # Book から作るときは著者の行（Book.author_list）を、
    # 辞書から作るとき（一覧で読書状態を添えるとき）は "authors" を読む
    authors: list[AuthorResponse] = Field(
        validation_alias=AliasChoices("author_list", "authors")
    )
    publisher: str | None
    published_date: str | None
    list_price: int | None
    cover_image_url: str | None
    disposed_on: date | None
    created_at: UtcDatetime


class BookListItemResponse(BookResponse):
    """書籍一覧の1冊。読書状態で絞り込めるよう、書誌情報に読書状態を添える"""

    # APIから登録した本には読書記録が必ずあるので、NULLはDBを直接変更した場合だけ
    reading_status: Literal["unread", "reading", "finished"] | None


class AuthorBooksResponse(BaseModel):
    """著者1人と、その著者の本の一覧"""

    id: int
    name: str
    # 新しく登録した順。本の一覧（GET /api/books）の1冊と同じ形
    books: list[BookListItemResponse]


class IsbnLookupResponse(BaseModel):
    """ISBNから取得した書誌情報のレスポンス。保存はしない。取得できなかった項目は null

    文字数の上限は超えていても切り詰めない。画面でフォームに入れ、
    保存のときに BookCreate の検証で利用者に気づいてもらう
    """

    # ISBN-13にそろえた値
    isbn: str
    title: str | None
    # 取得できなかったときは空の配列
    authors: list[str]
    publisher: str | None
    published_date: str | None
    list_price: int | None
    cover_image_url: str | None


class PurchaseCreate(BaseModel):
    """購入記録の追加・更新のリクエスト"""

    model_config = ConfigDict(extra="forbid")

    purchased_on: date
    amount: int = Field(ge=0, le=MAX_PRICE)
    store: str | None = None
    memo: str | None = None

    @field_validator("store")
    @classmethod
    def _validate_store(cls, value: str | None) -> str | None:
        return _check_max_length(_blank_to_none(value), MAX_STORE_LENGTH, "購入店")

    @field_validator("memo")
    @classmethod
    def _validate_memo(cls, value: str | None) -> str | None:
        return _check_max_length(_blank_to_none(value), MAX_MEMO_LENGTH, "メモ")


class PurchaseResponse(BaseModel):
    """購入記録のレスポンス"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    book_id: int
    purchased_on: date
    amount: int
    store: str | None
    memo: str | None
    created_at: UtcDatetime


class ReadingRecordUpdate(BaseModel):
    """読書記録の更新のリクエスト"""

    model_config = ConfigDict(extra="forbid")

    # 日付は覚えていないこともあるので、状態との組み合わせはチェックしない
    status: Literal["unread", "reading", "finished"]
    started_at: date | None = None
    finished_at: date | None = None
    memo: str | None = None

    @field_validator("memo")
    @classmethod
    def _validate_memo(cls, value: str | None) -> str | None:
        return _check_max_length(_blank_to_none(value), MAX_MEMO_LENGTH, "メモ")

    @model_validator(mode="after")
    def _finished_at_must_not_be_before_started_at(self) -> Self:
        if (
            self.started_at is not None
            and self.finished_at is not None
            and self.finished_at < self.started_at
        ):
            raise ValueError("読了日は開始日以降の日付にしてください")
        return self


class ReadingRecordResponse(BaseModel):
    """読書記録のレスポンス"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    book_id: int
    status: Literal["unread", "reading", "finished"]
    started_at: date | None
    finished_at: date | None
    memo: str | None


class YearlyExpenseResponse(BaseModel):
    """1年分の書籍費の合計"""

    year: int = Field(description="年（購入日の年）")
    total: int = Field(
        description="その年の購入記録の金額の合計（税込・円）。本の定価ではない"
    )
    count: int = Field(description="その年の購入記録の件数（冊数ではない）")


class MonthlyExpenseResponse(BaseModel):
    """1か月分の書籍費の合計"""

    month: int = Field(description="月（1〜12）")
    total: int = Field(description="その月の購入記録の金額の合計（税込・円）")
    count: int = Field(description="その月の購入記録の件数")


class YearExpenseDetailResponse(BaseModel):
    """1年分の書籍費の合計と、その月ごとの内訳"""

    year: int = Field(description="年（購入日の年）")
    total: int = Field(description="その年の購入記録の金額の合計（税込・円）")
    count: int = Field(description="その年の購入記録の件数")
    months: list[MonthlyExpenseResponse] = Field(
        description="1月から12月まで、購入のない月も0で含めて必ず12か月分"
    )


class BookSummaryResponse(BaseModel):
    """一覧や明細に添える本の情報。詳しい情報は id で本の詳細を取る"""

    model_config = ConfigDict(from_attributes=True)

    id: int = Field(description="本の ID")
    title: str = Field(description="書名")
    authors: list[str] = Field(description="著者の名前。並び順どおり。著者のない本は空")


class ExpensePurchaseResponse(BaseModel):
    """書籍費の明細の1行（購入記録1件）"""

    id: int = Field(description="購入記録の ID（本の ID ではない）")
    purchased_on: date = Field(description="購入日")
    amount: int = Field(description="実際に支払った金額（税込・円）")
    store: str | None = Field(description="購入した店")
    memo: str | None = Field(description="購入のメモ")
    book: BookSummaryResponse = Field(description="買った本")


class MonthExpenseDetailResponse(BaseModel):
    """1か月分の書籍費の合計と、その明細"""

    year: int = Field(description="年")
    month: int = Field(description="月（1〜12）")
    total: int = Field(description="その月の購入記録の金額の合計（税込・円）")
    count: int = Field(description="その月の購入記録の件数")
    purchases: list[ExpensePurchaseResponse] = Field(
        description="購入記録の明細。購入日の古い順。同じ日の中は記録した順"
    )


class TsundokuResponse(BaseModel):
    """積読の本1冊。購入日と金額は、その本の最初の購入のもの"""

    book: BookSummaryResponse
    status: Literal["unread", "reading"]
    # 最初の購入日。この日から積んでいるとみなす
    first_purchased_on: date
    first_purchase_amount: int
    # その本の購入記録の件数（買い直した本では2件以上）
    purchase_count: int
