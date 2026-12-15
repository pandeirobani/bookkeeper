"""本の著者（authors・book_authors）を API で登録・更新・削除するときのテスト"""

from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, func, select
from sqlalchemy.orm import Session

from app.models import Author, BookAuthor


def create_book(client: TestClient, authors: list[str], title: str = "本") -> int:
    response = client.post("/api/books", json={"title": title, "authors": authors})
    assert response.status_code == 201, response.json()
    return response.json()["id"]


def update_authors(client: TestClient, book_id: int, authors: list[str]) -> None:
    response = client.put(
        f"/api/books/{book_id}", json={"title": "本", "authors": authors}
    )
    assert response.status_code == 200, response.json()


def names(book: dict[str, object]) -> list[str]:
    """本のレスポンスの著者（ID と名前の組）から、名前だけを並べる"""
    authors = book["authors"]
    assert isinstance(authors, list)
    return [author["name"] for author in authors]


def author_names(session: Session) -> list[str]:
    """authors 表にいる著者の名前（名前の順）"""
    return list(session.scalars(select(Author.name).order_by(Author.name)))


# --- 登録・取得 ---


def test_authors_are_returned_in_saved_order(client: TestClient):
    book_id = create_book(client, ["著者B", "著者A", "著者C"])

    response = client.get(f"/api/books/{book_id}")

    assert names(response.json()) == ["著者B", "著者A", "著者C"]


def test_book_without_authors_returns_empty_list(client: TestClient):
    book_id = create_book(client, [])

    assert names(client.get(f"/api/books/{book_id}").json()) == []


def test_omitted_or_null_authors_become_empty(client: TestClient):
    omitted = client.post("/api/books", json={"title": "本"})
    null = client.post("/api/books", json={"title": "本", "authors": None})

    assert names(omitted.json()) == []
    assert names(null.json()) == []


def test_name_with_comma_is_kept_as_one_author(client: TestClient):
    # カンマ区切りの文字列では、1人の名前の中のカンマと人の区切りを見分けられなかった
    book_id = create_book(client, ["Martin Luther King, Jr.", "著者B"])

    authors = names(client.get(f"/api/books/{book_id}").json())

    assert authors == ["Martin Luther King, Jr.", "著者B"]


def test_same_name_is_saved_as_one_author(client: TestClient, session: Session):
    create_book(client, ["共通の著者", "著者A"], title="本1")
    create_book(client, ["共通の著者"], title="本2")

    assert author_names(session) == ["共通の著者", "著者A"]


def test_names_are_stripped(client: TestClient):
    book_id = create_book(client, ["  著者A　", "著者B"])

    assert names(client.get(f"/api/books/{book_id}").json()) == ["著者A", "著者B"]


# --- 更新 ---


def test_update_can_reorder_authors(client: TestClient):
    # 主キー (book_id, position) がぶつからずに入れ替えられること
    book_id = create_book(client, ["著者A", "著者B"])

    update_authors(client, book_id, ["著者B", "著者A"])

    assert names(client.get(f"/api/books/{book_id}").json()) == ["著者B", "著者A"]


def test_update_replaces_authors(client: TestClient, session: Session):
    book_id = create_book(client, ["著者A", "著者B"])

    update_authors(client, book_id, ["著者C"])

    assert names(client.get(f"/api/books/{book_id}").json()) == ["著者C"]
    # どの本にもいなくなった著者は消える
    assert author_names(session) == ["著者C"]


def test_update_keeps_author_used_by_other_book(client: TestClient, session: Session):
    book_id = create_book(client, ["共通の著者"], title="本1")
    create_book(client, ["共通の著者"], title="本2")

    update_authors(client, book_id, [])

    assert author_names(session) == ["共通の著者"]


def test_failed_update_keeps_authors(client: TestClient, session: Session):
    book_id = create_book(client, ["著者A"])

    response = client.put(
        f"/api/books/{book_id}", json={"title": "", "authors": ["著者B"]}
    )

    assert response.status_code == 422
    assert names(client.get(f"/api/books/{book_id}").json()) == ["著者A"]
    assert author_names(session) == ["著者A"]


# --- 削除 ---


def test_delete_removes_authors_only_in_that_book(client: TestClient, session: Session):
    book_id = create_book(client, ["共通の著者", "この本だけの著者"], title="本1")
    create_book(client, ["共通の著者"], title="本2")

    response = client.delete(f"/api/books/{book_id}")

    assert response.status_code == 204
    assert author_names(session) == ["共通の著者"]
    links = session.scalar(select(func.count()).select_from(BookAuthor))
    assert links == 1


# --- 入力の検証 ---


@pytest.mark.parametrize(
    ("authors", "message"),
    [
        (["あ" * 101], "著者の名前は100文字以内で入力してください"),
        (["著者A", "  "], "著者の名前を入力してください"),
        (["著者A", "著者A"], "同じ著者が2回入っています"),
        ([f"著者{i}" for i in range(21)], "著者は20人以内で入力してください"),
        ("著者A,著者B", "著者は配列で指定してください"),
    ],
)
def test_invalid_authors_return_422_in_japanese(
    client: TestClient, session: Session, authors: object, message: str
):
    response = client.post("/api/books", json={"title": "本", "authors": authors})

    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", "authors"]
    assert error["msg"] == message
    assert author_names(session) == []


def test_non_string_author_returns_422_with_field_label(client: TestClient):
    response = client.post("/api/books", json={"title": "本", "authors": ["著者A", 1]})

    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", "authors", 1]
    assert error["msg"] == "著者は文字列で入力してください"


def test_limits_are_inclusive(client: TestClient):
    authors = ["あ" * 100, *[f"著者{i}" for i in range(19)]]

    book_id = create_book(client, authors)

    assert names(client.get(f"/api/books/{book_id}").json()) == authors


# --- SQL の回数（N+1 にならないこと） ---


@contextmanager
def count_queries(engine: Engine) -> Iterator[list[str]]:
    """この中で DB に送った SQL を数える"""
    statements: list[str] = []

    def before_cursor_execute(*args: object) -> None:
        statements.append(str(args[2]))

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)


def test_list_books_query_count_does_not_grow_with_books(
    client: TestClient, engine: Engine
):
    create_book(client, ["著者A", "著者B"], title="本1")
    with count_queries(engine) as few:
        client.get("/api/books")

    for i in range(2, 11):
        create_book(client, [f"著者{i}"], title=f"本{i}")
    with count_queries(engine) as many:
        response = client.get("/api/books")

    assert len(response.json()) == 10
    # 本が1冊でも10冊でも、SQL の回数は同じ（本ごとに著者を読みに行かない）
    assert len(many) == len(few)
