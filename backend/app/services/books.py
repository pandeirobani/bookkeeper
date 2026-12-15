"""本を検索する処理と、本1冊の詳しい情報を取り出す処理。MCP サーバーから使う

画面の検索はブラウザの中で全件から絞り込んでいる（frontend/src/utils/search.ts）。
MCP では AI が全件を受け取らずに済むよう、サーバーで絞り込む。
一致のルールは画面と同じにする。

結果のモデルは API のモデル（app/schemas.py）とは別に作る。
モデルの docstring と Field の説明は AI に届くので、AI 向けに書く
"""

import unicodedata
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Book, Purchase, ReadingRecord

ReadingStatus = Literal["unread", "reading", "finished"]


class BookSearchItem(BaseModel):
    """検索に当てはまった本1冊。詳しい情報は、本の詳細のツールで id を指定して取る"""

    id: int = Field(description="本の ID。本の詳細のツールに渡す")
    title: str = Field(description="書名")
    authors: list[str] = Field(description="著者の名前。並び順どおり。著者のない本は空")
    reading_status: ReadingStatus | None = Field(
        description="読書状態。unread は未読、reading は読書中、finished は読了"
    )
    disposed_on: date | None = Field(
        description="売った・譲ったなどで手放した日。手元にある本は null"
    )


class BookSearchResult(BaseModel):
    """本の検索の結果"""

    total: int = Field(
        description=(
            "条件に当てはまった本の数。books の件数より多ければ、limit で切れている"
        )
    )
    books: list[BookSearchItem] = Field(
        description="当てはまった本。新しく登録した順に、最大で limit 冊"
    )


def _normalize(text: str) -> str:
    """比べる前にそろえる。全角と半角（ＡとA、１と1など）、大文字と小文字の違いをなくす"""
    return unicodedata.normalize("NFKC", text).lower()


def _matches_keyword(title: str, authors: list[str], terms: list[str]) -> bool:
    """すべての語が、それぞれ書名か、著者のだれかの名前に含まれれば一致とする"""
    normalized_title = _normalize(title)
    normalized_authors = [_normalize(name) for name in authors]
    return all(
        term in normalized_title or any(term in name for name in normalized_authors)
        for term in terms
    )


def search_books(
    session: Session,
    keyword: str | None,
    statuses: list[ReadingStatus] | None,
    limit: int,
) -> BookSearchResult:
    """書名・著者のキーワードと読書状態で本を絞り込み、新しく登録した順に返す。

    キーワードは空白（全角の空白も）で区切り、すべての語がそれぞれ書名か著者の
    どちらかに含まれる本に一致する。空や空白だけのキーワードは、すべての本に一致する。
    読書状態は、指定したどれかに当てはまる本に一致する。指定しなければ絞り込まない
    """
    terms = _normalize(keyword or "").split()
    # 一致のルール（NFKC での正規化）は SQL では書けないので、全件を読んでから絞り込む。
    # 1人で使う蔵書の量なら、これで十分速い
    # 著者は Book.author_links の selectin で、読んだ本の分をまとめて読む
    rows = session.execute(
        select(Book, ReadingRecord.status)
        .outerjoin(ReadingRecord, ReadingRecord.book_id == Book.id)
        # 登録した順は id で決める（app/routers/books.py の select_book_list_items）
        .order_by(Book.id.desc())
    )
    matched = [
        BookSearchItem(
            id=book.id,
            title=book.title,
            authors=book.authors,
            reading_status=reading_status,
            disposed_on=book.disposed_on,
        )
        for book, reading_status in rows
        if _matches_keyword(book.title, book.authors, terms)
        and (not statuses or reading_status in statuses)
    ]
    return BookSearchResult(total=len(matched), books=matched[:limit])


class BookNotFoundError(Exception):
    """指定した id の本がない"""

    def __init__(self, book_id: int) -> None:
        super().__init__(f"id が {book_id} の本はありません")
        self.book_id = book_id


class ReadingDetail(BaseModel):
    """本の読書記録"""

    status: ReadingStatus = Field(
        description="読書状態。unread は未読、reading は読書中、finished は読了"
    )
    started_at: date | None = Field(description="読み始めた日。記録がなければ null")
    finished_at: date | None = Field(description="読み終えた日。記録がなければ null")
    memo: str | None = Field(description="読書のメモ（感想など）")


class PurchaseDetail(BaseModel):
    """本の購入記録1件"""

    purchased_on: date = Field(description="購入日")
    amount: int = Field(description="実際に支払った金額（税込・円）")
    store: str | None = Field(description="購入した店")
    memo: str | None = Field(description="購入のメモ")


class BookDetail(BaseModel):
    """本1冊の詳しい情報。書誌情報・読書記録・購入記録をまとめたもの"""

    id: int = Field(description="本の ID")
    isbn: str | None = Field(description="ISBN-13。ISBN のない本は null")
    title: str = Field(description="書名")
    authors: list[str] = Field(description="著者の名前。並び順どおり。著者のない本は空")
    publisher: str | None = Field(description="出版社")
    published_date: str | None = Field(
        description=(
            "出版日。YYYY・YYYY-MM・YYYY-MM-DD のどれか"
            "（日や月がわからない本は年や年月まで）"
        )
    )
    list_price: int | None = Field(
        description=(
            "定価（税込・円）。実際に支払った金額ではないので、"
            "書籍費には purchases の amount を使う"
        )
    )
    disposed_on: date | None = Field(
        description="売った・譲ったなどで手放した日。手元にある本は null"
    )
    reading: ReadingDetail | None = Field(description="読書記録。記録のない本は null")
    purchases: list[PurchaseDetail] = Field(
        description=(
            "購入記録。購入日の古い順。同じ本を買い直すと複数になる。"
            "図書館で借りた本やもらった本は空"
        )
    )
    purchase_total: int = Field(
        description="purchases の amount の合計（円）。購入記録がなければ 0"
    )


def get_book_detail(session: Session, book_id: int) -> BookDetail:
    """本1冊の書誌情報・読書記録・購入記録をまとめて返す。

    本がなければ BookNotFoundError を投げる
    """
    book = session.get(Book, book_id)
    if book is None:
        raise BookNotFoundError(book_id)
    record = session.scalar(
        select(ReadingRecord).where(ReadingRecord.book_id == book_id)
    )
    purchases = session.scalars(
        select(Purchase)
        .where(Purchase.book_id == book_id)
        .order_by(Purchase.purchased_on, Purchase.id)
    ).all()
    return BookDetail(
        id=book.id,
        isbn=book.isbn,
        title=book.title,
        authors=book.authors,
        publisher=book.publisher,
        published_date=book.published_date,
        list_price=book.list_price,
        disposed_on=book.disposed_on,
        reading=(
            None
            if record is None
            else ReadingDetail(
                status=record.status,
                started_at=record.started_at,
                finished_at=record.finished_at,
                memo=record.memo,
            )
        ),
        purchases=[
            PurchaseDetail(
                purchased_on=purchase.purchased_on,
                amount=purchase.amount,
                store=purchase.store,
                memo=purchase.memo,
            )
            for purchase in purchases
        ],
        purchase_total=sum(purchase.amount for purchase in purchases),
    )


class ReadingRecordNotFoundError(Exception):
    """本に読書記録がない。

    API から登録した本には必ずあるので、DB を直接変更した場合だけ
    """

    def __init__(self, book_id: int) -> None:
        super().__init__(f"id が {book_id} の本には読書記録がありません")
        self.book_id = book_id


class InvalidReadingDatesError(ValueError):
    """読み終えた日が、読み始めた日より前になっている"""

    def __init__(self, started_at: date, finished_at: date) -> None:
        super().__init__(
            f"読み終えた日（{finished_at}）が、"
            f"読み始めた日（{started_at}）より前になっています"
        )


def update_reading_status(
    session: Session,
    book_id: int,
    status: ReadingStatus,
    started_at: date | None,
    finished_at: date | None,
) -> BookDetail:
    """本の読書状態と、読み始めた日・読み終えた日を変え、変えたあとの本の詳細を返す。

    日付が None なら今の値のまま変えない。読書のメモは変えない。
    API の PUT（丸ごと置き換え）と違い、AI が送り忘れた項目で記録が消えないようにする。
    日付の自動入力はしない（API と同じ）。
    読み終えた日が読み始めた日より前になるなら、何も変えずに
    InvalidReadingDatesError を投げる。省いた日付は今の値で比べる
    """
    if session.get(Book, book_id) is None:
        raise BookNotFoundError(book_id)
    record = session.scalar(
        select(ReadingRecord).where(ReadingRecord.book_id == book_id)
    )
    if record is None:
        raise ReadingRecordNotFoundError(book_id)

    new_started_at = record.started_at if started_at is None else started_at
    new_finished_at = record.finished_at if finished_at is None else finished_at
    if (
        new_started_at is not None
        and new_finished_at is not None
        and new_finished_at < new_started_at
    ):
        raise InvalidReadingDatesError(new_started_at, new_finished_at)

    record.status = status
    record.started_at = new_started_at
    record.finished_at = new_finished_at
    session.commit()
    return get_book_detail(session, book_id)
