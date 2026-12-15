"""normalize authors

books.author（複数の著者をカンマでつないだ文字列）を、authors と
book_authors（books N : M authors）に移す。docs/db-design.md

Revision ID: 9b50b84f9b8d
Revises: e07278ae3709
Create Date: 2026-12-15 16:04:12.180195

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "9b50b84f9b8d"
down_revision: str | Sequence[str] | None = "e07278ae3709"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# データを移すための、この時点の表の形（アプリのモデルは今後変わりうるので使わない）
_books = sa.table("books", sa.column("id", sa.Integer), sa.column("author", sa.Text))
_authors = sa.table("authors", sa.column("id", sa.Integer), sa.column("name", sa.Text))
_book_authors = sa.table(
    "book_authors",
    sa.column("book_id", sa.Integer),
    sa.column("position", sa.Integer),
    sa.column("author_id", sa.Integer),
)


def split_author_names(author: str | None) -> list[str]:
    """カンマ区切りの著者を、名前の並びにする。空の名前と、同じ名前の2回目以降は除く"""
    names: list[str] = []
    for part in (author or "").split(","):
        name = part.strip()
        if name and name not in names:
            names.append(name)
    return names


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "authors",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_authors")),
        sa.UniqueConstraint("name", name=op.f("uq_authors_name")),
    )
    op.create_table(
        "book_authors",
        sa.Column("book_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("author_id", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "position >= 0", name=op.f("ck_book_authors_position_non_negative")
        ),
        sa.ForeignKeyConstraint(
            ["author_id"],
            ["authors.id"],
            name=op.f("fk_book_authors_author_id_authors"),
        ),
        sa.ForeignKeyConstraint(
            ["book_id"],
            ["books.id"],
            name=op.f("fk_book_authors_book_id_books"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("book_id", "position", name=op.f("pk_book_authors")),
        sa.UniqueConstraint(
            "book_id", "author_id", name=op.f("uq_book_authors_book_id")
        ),
    )
    with op.batch_alter_table("book_authors", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_book_authors_author_id"), ["author_id"], unique=False
        )

    # 今の著者の文字列をカンマで分けて移す。同じ名前は同じ著者にする
    connection = op.get_bind()
    author_ids: dict[str, int] = {}
    links: list[dict[str, int]] = []
    books = connection.execute(sa.select(_books.c.id, _books.c.author)).all()
    for book_id, author in books:
        for position, name in enumerate(split_author_names(author)):
            if name not in author_ids:
                author_ids[name] = connection.execute(
                    sa.insert(_authors).values(name=name).returning(_authors.c.id)
                ).scalar_one()
            links.append(
                {
                    "book_id": book_id,
                    "position": position,
                    "author_id": author_ids[name],
                }
            )
    if links:
        connection.execute(sa.insert(_book_authors), links)

    # batch_alter_table で列を消すと、books を作り直す。作り直した表からは
    # AUTOINCREMENT が抜け、消した本の ID が再び使われてしまう。
    # 表を作り直さない SQLite の DROP COLUMN（3.35 以降）を使う
    op.execute("ALTER TABLE books DROP COLUMN author")


def downgrade() -> None:
    """Downgrade schema."""
    # 列を足すだけなら、SQLite でも表は作り直さない
    op.add_column("books", sa.Column("author", sa.Text(), nullable=True))

    # 著者を並び順どおりにカンマでつないで戻す
    connection = op.get_bind()
    names_by_book: dict[int, list[str]] = {}
    rows = connection.execute(
        sa.select(_book_authors.c.book_id, _authors.c.name)
        .join(_authors, _authors.c.id == _book_authors.c.author_id)
        .order_by(_book_authors.c.book_id, _book_authors.c.position)
    )
    for book_id, name in rows:
        names_by_book.setdefault(book_id, []).append(name)
    for book_id, names in names_by_book.items():
        connection.execute(
            sa.update(_books)
            .where(_books.c.id == book_id)
            .values(author=",".join(names))
        )

    with op.batch_alter_table("book_authors", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_book_authors_author_id"))

    op.drop_table("book_authors")
    op.drop_table("authors")
