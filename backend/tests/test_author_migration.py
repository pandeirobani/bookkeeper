"""著者を正規化するマイグレーション（9b50b84f9b8d）のテスト

books.author（カンマ区切りの文字列）が authors・book_authors に移り、
元に戻すとカンマ区切りの文字列に戻ること。購入記録などが消えないこと
"""

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

BEFORE = "e07278ae3709"
AFTER = "9b50b84f9b8d"


@pytest.fixture
def old_engine(db_url: str, alembic_config: Config):
    """著者がまだ books.author にある形の DB"""
    command.upgrade(alembic_config, BEFORE)
    engine = create_engine(db_url)
    yield engine
    engine.dispose()


def insert_book(engine: Engine, book_id: int, author: str | None) -> None:
    with engine.begin() as connection:
        connection.execute(
            text("INSERT INTO books (id, title, author) VALUES (:id, '本', :author)"),
            {"id": book_id, "author": author},
        )


def authors_by_book(engine: Engine) -> dict[int, list[str]]:
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT ba.book_id, a.name FROM book_authors ba"
                " JOIN authors a ON a.id = ba.author_id"
                " ORDER BY ba.book_id, ba.position"
            )
        )
        result: dict[int, list[str]] = {}
        for book_id, name in rows:
            result.setdefault(book_id, []).append(name)
        return result


def test_upgrade_splits_authors_in_order(old_engine: Engine, alembic_config: Config):
    insert_book(old_engine, 1, "著者B,著者A")
    insert_book(old_engine, 2, " 著者A , 著者C ")  # 前後の空白は除く
    insert_book(old_engine, 3, None)
    insert_book(old_engine, 4, "著者D,,著者D")  # 空の名前と、2回目の同じ名前は除く

    command.upgrade(alembic_config, AFTER)

    assert authors_by_book(old_engine) == {
        1: ["著者B", "著者A"],
        2: ["著者A", "著者C"],
        4: ["著者D"],
    }
    with old_engine.connect() as connection:
        count = connection.execute(text("SELECT COUNT(*) FROM authors")).scalar_one()
    # 同じ名前は1人の著者にまとまる
    assert count == 4


def test_upgrade_keeps_purchases_and_reading_records(
    old_engine: Engine, alembic_config: Config
):
    # books の列を消すときに表を作り直すと、CASCADE で子の行が消えてしまう
    insert_book(old_engine, 1, "著者A")
    with old_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO purchases (book_id, purchased_on, amount)"
                " VALUES (1, '2026-10-01', 1000)"
            )
        )
        connection.execute(
            text("INSERT INTO reading_records (book_id, status) VALUES (1, 'reading')")
        )

    command.upgrade(alembic_config, AFTER)

    with old_engine.connect() as connection:
        purchases = connection.execute(
            text("SELECT COUNT(*) FROM purchases")
        ).scalar_one()
        records = connection.execute(
            text("SELECT COUNT(*) FROM reading_records")
        ).scalar_one()
    assert (purchases, records) == (1, 1)


def test_downgrade_joins_authors_with_comma(old_engine: Engine, alembic_config: Config):
    insert_book(old_engine, 1, "著者B,著者A")
    insert_book(old_engine, 2, None)
    command.upgrade(alembic_config, AFTER)

    command.downgrade(alembic_config, BEFORE)

    with old_engine.connect() as connection:
        rows = connection.execute(
            text("SELECT id, author FROM books ORDER BY id")
        ).all()
    assert [tuple(row) for row in rows] == [(1, "著者B,著者A"), (2, None)]
