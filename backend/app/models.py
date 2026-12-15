"""テーブル定義。docs/db-design.md に従う"""

from datetime import date, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Author(Base):
    """著者。同じ名前は同じ著者とみなす（同姓同名の別人は区別できない）"""

    __tablename__ = "authors"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)


class BookAuthor(Base):
    """本と著者の結び付き（books N : M authors）。position は本の中での並び順"""

    __tablename__ = "book_authors"
    __table_args__ = (
        # 同じ本に同じ著者を2回入れない
        UniqueConstraint("book_id", "author_id"),
        CheckConstraint("position >= 0", name="position_non_negative"),
    )

    # 本を削除すると結び付きも一緒に削除する。主キーは (book_id, position)
    book_id: Mapped[int] = mapped_column(
        ForeignKey("books.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(primary_key=True)
    # 著者から本を探すときに使うのでインデックスを付ける。
    # 本に結び付いている著者は削除できない（どの本にもない著者は、アプリが消す）
    author_id: Mapped[int] = mapped_column(ForeignKey("authors.id"), index=True)
    # 結び付きを読むときは、いつも著者の名前も使うので、JOIN で一緒に読む
    author: Mapped[Author] = relationship(lazy="joined")


class Book(Base):
    """書誌情報"""

    __tablename__ = "books"
    __table_args__ = (
        CheckConstraint("list_price >= 0", name="list_price_non_negative"),
        # YYYY・YYYY-MM・YYYY-MM-DD のどれか（app/published_date.py でそろえる）。
        # 月や日の範囲まではここでは確かめない
        CheckConstraint(
            "published_date IS NULL"
            " OR published_date GLOB '[0-9][0-9][0-9][0-9]'"
            " OR published_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
            " OR published_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'",
            name="published_date_format",
        ),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # ISBN-13で統一して保存。ISBNのない本はNULL
    isbn: Mapped[str | None] = mapped_column(unique=True)
    title: Mapped[str]
    publisher: Mapped[str | None]
    # 年・年月・年月日のどれか（YYYY・YYYY-MM・YYYY-MM-DD）。日や月がわからない本も
    # あるので日付型にはしない。この形なら文字列のまま並べても日付の順になる
    published_date: Mapped[str | None]
    # 定価（税込・円）。書籍費の集計には使わない
    list_price: Mapped[int | None]
    cover_image_url: Mapped[str | None]
    # 手放した日（売った・譲った・捨てたなど）。手元にある本はNULL
    disposed_on: Mapped[date | None]
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )
    # 著者との結び付き（並び順どおり）。一覧で本ごとに読むと本の数だけ SQL が
    # 走る（N+1）ので、selectin で「読んだ本の分をまとめて1回」で読む
    author_links: Mapped[list[BookAuthor]] = relationship(
        order_by=BookAuthor.position,
        cascade="all, delete-orphan",
        lazy="selectin",
    )

    @property
    def author_list(self) -> list[Author]:
        """著者を並び順どおりに返す"""
        return [link.author for link in self.author_links]

    @property
    def authors(self) -> list[str]:
        """著者の名前を並び順どおりに返す"""
        return [author.name for author in self.author_list]


class Purchase(Base):
    """購入記録"""

    __tablename__ = "purchases"
    __table_args__ = (
        CheckConstraint("amount >= 0", name="amount_non_negative"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # 本を削除すると購入記録も一緒に削除する
    book_id: Mapped[int] = mapped_column(
        ForeignKey("books.id", ondelete="CASCADE"), index=True
    )
    purchased_on: Mapped[date] = mapped_column(index=True)
    # 実際に支払った金額（税込・円）
    amount: Mapped[int]
    store: Mapped[str | None]
    memo: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )


class ReadingRecord(Base):
    """読書記録（1冊につき1記録）"""

    __tablename__ = "reading_records"
    __table_args__ = (
        CheckConstraint(
            "status IN ('unread', 'reading', 'finished')", name="status_valid"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # 本を削除すると読書記録も一緒に削除する
    book_id: Mapped[int] = mapped_column(
        ForeignKey("books.id", ondelete="CASCADE"), unique=True
    )
    status: Mapped[str]
    started_at: Mapped[date | None]
    finished_at: Mapped[date | None]
    memo: Mapped[str | None]
