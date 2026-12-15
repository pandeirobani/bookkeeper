"""出版日の形をそろえるマイグレーション（4a94ef341f25）のテスト"""

from collections.abc import Iterator

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

BEFORE = "d42bf5d2c010"
AFTER = "4a94ef341f25"

# 入れる値 → マイグレーションのあとの値
DATES = {
    1: ("2024-05-10", "2024-05-10"),
    2: ("1990.4", "1990-04"),
    3: ("2024/5/1", "2024-05-01"),
    4: ("199004", "1990-04"),
    5: ("1990年頃", None),  # そろえられない値は NULL にする
    6: ("2023-02-29", None),  # ありえない日付も NULL にする
    7: (None, None),
}


@pytest.fixture
def old_engine(db_url: str, alembic_config: Config) -> Iterator[Engine]:
    """出版日が自由な文字列だったころの DB に、本と、本につながる行を入れる"""
    command.upgrade(alembic_config, BEFORE)
    engine = create_engine(db_url)
    with engine.begin() as connection:
        for book_id, (published_date, _) in DATES.items():
            connection.execute(
                text(
                    "INSERT INTO books (id, title, published_date)"
                    " VALUES (:id, '本', :published_date)"
                ),
                {"id": book_id, "published_date": published_date},
            )
        connection.execute(text("INSERT INTO authors (id, name) VALUES (1, '著者')"))
        connection.execute(
            text(
                "INSERT INTO book_authors (book_id, position, author_id)"
                " VALUES (1, 0, 1)"
            )
        )
        connection.execute(
            text("INSERT INTO reading_records (book_id, status) VALUES (1, 'reading')")
        )
        connection.execute(
            text(
                "INSERT INTO purchases (book_id, purchased_on, amount)"
                " VALUES (1, '2026-10-01', 1000)"
            )
        )
        # いちばん大きい ID の本を消しておく（その ID を使い直さないことを確かめる）
        connection.execute(text("INSERT INTO books (id, title) VALUES (99, '消す本')"))
        connection.execute(text("DELETE FROM books WHERE id = 99"))
    yield engine
    engine.dispose()


def published_dates(engine: Engine) -> dict[int, str | None]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, published_date FROM books"))
        return {book_id: value for book_id, value in rows}


def count(engine: Engine, table: str) -> int:
    with engine.connect() as connection:
        return connection.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one()


def test_upgrade_normalizes_dates(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    assert published_dates(old_engine) == {
        book_id: after for book_id, (_, after) in DATES.items()
    }


def test_upgrade_keeps_related_rows_and_cascade(
    old_engine: Engine, alembic_config: Config
):
    command.upgrade(alembic_config, AFTER)

    # 作り直しても、本につながる行は消えない
    for table in ("book_authors", "reading_records", "purchases"):
        assert count(old_engine, table) == 1, table

    # 本を消すと、つながる行も消える（ON DELETE CASCADE が残っている）
    with old_engine.begin() as connection:
        connection.exec_driver_sql("PRAGMA foreign_keys=ON")
        connection.execute(text("DELETE FROM books WHERE id = 1"))
    for table in ("book_authors", "reading_records", "purchases"):
        assert count(old_engine, table) == 0, table


def test_upgrade_does_not_reuse_deleted_ids(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    with old_engine.begin() as connection:
        connection.execute(text("INSERT INTO books (title) VALUES ('新しい本')"))
        new_id = connection.execute(
            text("SELECT id FROM books WHERE title = '新しい本'")
        ).scalar_one()

    # 消した本の 99 を使い直さない（id の順が登録した順のまま）
    assert new_id == 100


def test_upgrade_adds_check_constraint(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    with (
        pytest.raises(IntegrityError, match="CHECK constraint failed"),
        old_engine.begin() as connection,
    ):
        connection.execute(
            text("INSERT INTO books (title, published_date) VALUES ('本', '2024/5')")
        )


def test_downgrade_removes_check_and_keeps_rows(
    old_engine: Engine, alembic_config: Config
):
    command.upgrade(alembic_config, AFTER)

    command.downgrade(alembic_config, BEFORE)

    assert len(published_dates(old_engine)) == len(DATES)
    with old_engine.begin() as connection:
        connection.execute(
            text("INSERT INTO books (title, published_date) VALUES ('本', '2024/5')")
        )
        new_id = connection.execute(
            text("SELECT id FROM books WHERE published_date = '2024/5'")
        ).scalar_one()
    assert new_id == 100
