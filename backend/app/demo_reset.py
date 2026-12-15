"""公開しているデモ環境で、DB をサンプルのデータに戻す。

    python -m app.demo_reset

- 環境変数 DEMO_RESET_ON_START が true のときだけ動く。手元では設定しないので、
  手元の DB が消えることはない
- 本番用のイメージは、起動のたびに（alembic upgrade head の後で）これを実行する。
  AWS の EC2 は平日の毎朝起動するので、毎朝サンプルのデータに戻る（docs/aws.md）
- 本・著者・購入記録・読書記録をすべて消してからサンプルを入れる。
  1 つのトランザクションで行うので、
  途中で失敗しても、消えただけの半端な状態にはならない
"""

import os
from collections.abc import Mapping
from datetime import date

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.models import Author, Book, BookAuthor, Purchase, ReadingRecord
from app.sample_data import add_sample_data

DEMO_RESET_ENV = "DEMO_RESET_ON_START"


def is_demo(env: Mapping[str, str]) -> bool:
    """デモ環境（起動のたびにデータを初期化する環境）かどうか"""
    return env.get(DEMO_RESET_ENV, "").strip().lower() == "true"


def reset_to_sample_data(session: Session, today: date) -> int:
    """すべてのデータを消してサンプルのデータを入れ、入れた本の冊数を返す"""
    try:
        # 本を参照しているものから消す
        session.execute(delete(Purchase))
        session.execute(delete(ReadingRecord))
        session.execute(delete(BookAuthor))
        session.execute(delete(Book))
        session.execute(delete(Author))
        count = add_sample_data(session, today)
        session.commit()
    except Exception:
        session.rollback()
        raise
    return count


def main() -> None:
    if not is_demo(os.environ):
        print(f"{DEMO_RESET_ENV} が true でないので、データは初期化しません")
        return
    with SessionLocal() as session:
        count = reset_to_sample_data(session, date.today())
    print(f"データを初期化し、サンプルの本を{count}冊入れました")


if __name__ == "__main__":
    main()
