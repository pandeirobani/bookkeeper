from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.demo_reset import is_demo, reset_to_sample_data
from app.main import app
from app.models import Author, Book, Purchase, ReadingRecord
from app.sample_data import SAMPLE_BOOKS
from app.services.authors import set_book_authors

TODAY = date(2026, 12, 10)


def _count(
    session: Session, model: type[Author | Book | Purchase | ReadingRecord]
) -> int:
    return session.scalar(select(func.count()).select_from(model)) or 0


@pytest.mark.parametrize(
    ("env", "expected"),
    [
        ({}, False),
        ({"DEMO_RESET_ON_START": ""}, False),
        ({"DEMO_RESET_ON_START": "false"}, False),
        ({"DEMO_RESET_ON_START": "1"}, False),
        ({"DEMO_RESET_ON_START": "true"}, True),
        ({"DEMO_RESET_ON_START": " TRUE "}, True),
    ],
)
def test_true_のときだけデモ環境とみなす(env: dict[str, str], expected: bool) -> None:
    assert is_demo(env) is expected


def test_登録したデータを消してサンプルだけにする(session: Session) -> None:
    book = Book(title="応募先の人が登録した本")
    session.add(book)
    session.flush()
    set_book_authors(session, book, ["応募先の人が入れた著者"])
    session.add(ReadingRecord(book_id=book.id, status="unread"))
    session.add(Purchase(book_id=book.id, purchased_on=TODAY, amount=1000))
    session.commit()

    count = reset_to_sample_data(session, TODAY)

    assert count == len(SAMPLE_BOOKS)
    titles = session.scalars(select(Book.title)).all()
    assert "応募先の人が登録した本" not in titles
    assert _count(session, Book) == len(SAMPLE_BOOKS)
    assert _count(session, ReadingRecord) == len(SAMPLE_BOOKS)
    # 著者もサンプルの本の著者だけになる
    sample_authors = {name for sample in SAMPLE_BOOKS for name in sample.book.authors}
    assert set(session.scalars(select(Author.name))) == sample_authors
    assert _count(session, Purchase) == sum(
        len(sample.purchases) for sample in SAMPLE_BOOKS
    )


def test_何度実行しても同じ結果になる(session: Session) -> None:
    reset_to_sample_data(session, TODAY)
    first = (_count(session, Book), _count(session, Purchase))
    reset_to_sample_data(session, TODAY)
    assert (_count(session, Book), _count(session, Purchase)) == first


def test_途中で失敗したら何も消さない(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    session.add(Book(title="残る本"))
    session.commit()

    def fail(_session: Session, _today: date) -> int:
        raise RuntimeError("サンプルを入れる途中で失敗")

    monkeypatch.setattr("app.demo_reset.add_sample_data", fail)
    with pytest.raises(RuntimeError):
        reset_to_sample_data(session, TODAY)

    assert session.scalars(select(Book.title)).all() == ["残る本"]


@pytest.mark.parametrize("demo", [False, True])
def test_health_はデモ環境かどうかを返す(demo: bool) -> None:
    original = app.state.demo
    app.state.demo = demo
    try:
        response = TestClient(app).get("/api/health")
    finally:
        app.state.demo = original
    assert response.json() == {"status": "ok", "demo": demo}
