"""published date format

出版日（books.published_date）の形を YYYY・YYYY-MM・YYYY-MM-DD の3つにそろえ、
DB にも CHECK 制約を付ける。

1. 今ある値をそろえる（2024/5/10 → 2024-05-10、199004 → 1990-04 など）。
   そろえられない値（1990.4 のような想定外の形や、ありえない日付）は NULL にする
2. CHECK 制約を付けるため、books を作り直す。作り直すと AUTOINCREMENT と、
   これまでに使った最大の ID（sqlite_sequence）が引き継がれないので、両方を付け直す

値をそろえる処理は、アプリの app/published_date.py と同じ決まりを、ここに書き写した。
アプリの処理を後で変えても、このマイグレーションの結果が変わらないようにするため

Revision ID: 4a94ef341f25
Revises: d42bf5d2c010
Create Date: 2026-12-15

"""

import re
import unicodedata
from collections.abc import Sequence
from datetime import date

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "4a94ef341f25"
down_revision: str | Sequence[str] | None = "d42bf5d2c010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECK_NAME = "published_date_format"
CHECK_SQL = (
    "published_date IS NULL"
    " OR published_date GLOB '[0-9][0-9][0-9][0-9]'"
    " OR published_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
    " OR published_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"
)

_SEPARATED = re.compile(r"(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?")
_KANJI = re.compile(r"(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?")
_COMPACT = re.compile(r"(\d{4})(\d{2})(\d{2})?")

_books = sa.table(
    "books",
    sa.column("id", sa.Integer),
    sa.column("published_date", sa.String),
)


def normalize_published_date(value: str | None) -> str | None:
    """出版日を YYYY・YYYY-MM・YYYY-MM-DD にする。空やそろえられない値は None"""
    if value is None:
        return None
    text = unicodedata.normalize("NFKC", value).strip()
    for pattern in (_SEPARATED, _KANJI, _COMPACT):
        match = pattern.fullmatch(text)
        if match is not None:
            break
    else:
        return None
    year_text, month_text, day_text = match.groups()
    year = int(year_text)
    month = 1 if month_text is None else int(month_text)
    day = 1 if day_text is None else int(day_text)
    try:
        date(year, month, day)
    except ValueError:
        return None
    if month_text is None:
        return f"{year:04d}"
    if day_text is None:
        return f"{year:04d}-{month:02d}"
    return f"{year:04d}-{month:02d}-{day:02d}"


def _books_sequence(connection: sa.Connection) -> int:
    """books でこれまでに使った最大の ID（sqlite_sequence）。記録がなければ 0"""
    seq = connection.execute(
        sa.text("SELECT seq FROM sqlite_sequence WHERE name = 'books'")
    ).scalar()
    return 0 if seq is None else int(seq)


def _restore_books_sequence(connection: sa.Connection, seq: int) -> None:
    """作り直した books に、これまでに使った最大の ID を戻す。

    作り直すと、新しい表の sqlite_sequence は「今ある行の最大の ID」になる。
    いちばん大きい ID の本を消していた場合、その ID が使い直されて、
    「id の大きい本ほど新しい」（並び順）が崩れるので戻す
    """
    connection.execute(
        sa.text("UPDATE sqlite_sequence SET seq = MAX(seq, :seq) WHERE name = 'books'"),
        {"seq": seq},
    )
    connection.execute(
        sa.text(
            "INSERT INTO sqlite_sequence (name, seq) SELECT 'books', :seq"
            " WHERE :seq > 0"
            " AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'books')"
        ),
        {"seq": seq},
    )


def upgrade() -> None:
    """Upgrade schema."""
    connection = op.get_bind()

    # 1. 今ある値をそろえる。読み終えてから書き換える
    rows = connection.execute(sa.select(_books.c.id, _books.c.published_date)).all()
    for book_id, published_date in rows:
        normalized = normalize_published_date(published_date)
        if normalized != published_date:
            connection.execute(
                _books.update()
                .where(_books.c.id == book_id)
                .values(published_date=normalized)
            )

    # 2. CHECK 制約を付けて作り直す。作り直すときは外部キーの検査を止めている
    # （migrations/env.py）ので、books を参照する表の行は消えない
    seq = _books_sequence(connection)
    with op.batch_alter_table(
        "books",
        recreate="always",
        table_kwargs={"sqlite_autoincrement": True},
    ) as batch_op:
        batch_op.create_check_constraint(CHECK_NAME, sa.text(CHECK_SQL))
    _restore_books_sequence(connection, seq)


def downgrade() -> None:
    """Downgrade schema."""
    # CHECK 制約を外す。そろえた値は元に戻せないので、そのまま残す
    connection = op.get_bind()
    seq = _books_sequence(connection)
    with op.batch_alter_table(
        "books",
        recreate="always",
        table_kwargs={"sqlite_autoincrement": True},
    ) as batch_op:
        batch_op.drop_constraint(CHECK_NAME, type_="check")
    _restore_books_sequence(connection, seq)
