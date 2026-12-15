"""restore purchases autoincrement

マイグレーション e07278ae3709 で purchases を作り直したとき（batch_alter_table）に、
表から AUTOINCREMENT が抜けた。AUTOINCREMENT がないと、いちばん大きい ID の行を
消したあと、その ID が次の行に再び使われる。表を作り直して AUTOINCREMENT を付け直す。

作り直すと、行は ID もそのままで新しい表に移り、次の ID は今ある最大の ID の次になる。
ただし、作り直す前に「いちばん大きい ID の行」を消していた場合、その ID は過去に
使ったことを記録していないので、一度だけ再び使われることがある

Revision ID: d42bf5d2c010
Revises: 9b50b84f9b8d
Create Date: 2026-12-15

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d42bf5d2c010"
down_revision: str | Sequence[str] | None = "9b50b84f9b8d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # 列や制約は今の表から読み取って引き継ぎ、AUTOINCREMENT だけを足して作り直す。
    # purchases を参照している表はないので、作り直しで消える行はない
    with op.batch_alter_table(
        "purchases",
        recreate="always",
        table_kwargs={"sqlite_autoincrement": True},
    ):
        pass


def downgrade() -> None:
    """Downgrade schema."""
    # 元の（AUTOINCREMENT のない）表に戻す。今の表から読み取った形で作り直すと、
    # AUTOINCREMENT は引き継がれない
    with op.batch_alter_table("purchases", recreate="always"):
        pass
