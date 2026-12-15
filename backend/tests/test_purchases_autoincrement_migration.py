"""purchases に AUTOINCREMENT を付け直すマイグレーション（d42bf5d2c010）のテスト"""

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

BEFORE = "9b50b84f9b8d"
AFTER = "d42bf5d2c010"


@pytest.fixture
def old_engine(db_url: str, alembic_config: Config):
    """purchases に AUTOINCREMENT がない形の DB に、本1冊と購入記録3件を入れる"""
    command.upgrade(alembic_config, BEFORE)
    engine = create_engine(db_url)
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO books (id, title) VALUES (1, '本')"))
        for purchase_id in (1, 2, 3):
            connection.execute(
                text(
                    "INSERT INTO purchases (id, book_id, purchased_on, amount)"
                    " VALUES (:id, 1, '2026-10-01', :amount)"
                ),
                {"id": purchase_id, "amount": purchase_id * 100},
            )
    yield engine
    engine.dispose()


def purchases(engine: Engine) -> list[tuple[int, int, int]]:
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT id, book_id, amount FROM purchases ORDER BY id")
        )
        return [tuple(row) for row in rows]


def table_sql(engine: Engine) -> str:
    with engine.connect() as connection:
        return connection.execute(
            text("SELECT sql FROM sqlite_master WHERE name = 'purchases'")
        ).scalar_one()


def test_upgrade_keeps_rows_and_ids(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    assert purchases(old_engine) == [(1, 1, 100), (2, 1, 200), (3, 1, 300)]
    assert "AUTOINCREMENT" in table_sql(old_engine)


def test_id_of_deleted_last_row_is_not_reused(
    old_engine: Engine, alembic_config: Config
):
    command.upgrade(alembic_config, AFTER)

    with old_engine.begin() as connection:
        connection.execute(text("DELETE FROM purchases WHERE id = 3"))
        connection.execute(
            text(
                "INSERT INTO purchases (book_id, purchased_on, amount)"
                " VALUES (1, '2026-10-02', 400)"
            )
        )

    # 消した 3 は使わず、4 になる
    assert purchases(old_engine)[-1] == (4, 1, 400)


def test_upgrade_keeps_cascade_and_indexes(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    with old_engine.begin() as connection:
        connection.execute(text("DELETE FROM books WHERE id = 1"))
        indexes = set(
            connection.execute(
                text(
                    "SELECT name FROM sqlite_master"
                    " WHERE type = 'index' AND tbl_name = 'purchases'"
                )
            ).scalars()
        )

    # 本を消すと購入記録も消える（ON DELETE CASCADE）
    assert purchases(old_engine) == []
    assert {"ix_purchases_book_id", "ix_purchases_purchased_on"} <= indexes


def test_downgrade_keeps_rows(old_engine: Engine, alembic_config: Config):
    command.upgrade(alembic_config, AFTER)

    command.downgrade(alembic_config, BEFORE)

    assert purchases(old_engine) == [(1, 1, 100), (2, 1, 200), (3, 1, 300)]
    assert "AUTOINCREMENT" not in table_sql(old_engine)
