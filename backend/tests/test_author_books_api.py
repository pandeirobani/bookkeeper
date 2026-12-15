"""著者の本の一覧（GET /api/authors/{author_id}）と、本の著者の ID のテスト"""

from fastapi.testclient import TestClient
from sqlalchemy import Engine

from tests.test_book_authors_api import count_queries, create_book


def author_id(client: TestClient, book_id: int, name: str) -> int:
    """本の著者から、名前で著者の ID を探す"""
    authors = client.get(f"/api/books/{book_id}").json()["authors"]
    return next(author["id"] for author in authors if author["name"] == name)


def book_titles(response_body: dict[str, object]) -> list[str]:
    books = response_body["books"]
    assert isinstance(books, list)
    return [book["title"] for book in books]


# --- 本の著者の ID ---


def test_book_returns_authors_with_id_and_name(client: TestClient):
    book_id = create_book(client, ["著者A", "著者B"])

    authors = client.get(f"/api/books/{book_id}").json()["authors"]

    assert [author["name"] for author in authors] == ["著者A", "著者B"]
    assert all(isinstance(author["id"], int) for author in authors)
    assert authors[0]["id"] != authors[1]["id"]


def test_same_author_has_same_id_in_every_book(client: TestClient):
    first = create_book(client, ["共通の著者"], title="本1")
    second = create_book(client, ["著者A", "共通の著者"], title="本2")

    assert author_id(client, first, "共通の著者") == author_id(
        client, second, "共通の著者"
    )


def test_book_list_returns_authors_with_id(client: TestClient):
    book_id = create_book(client, ["著者A"])

    listed = client.get("/api/books").json()[0]["authors"]

    assert listed == [{"id": author_id(client, book_id, "著者A"), "name": "著者A"}]


# --- 著者の本の一覧 ---


def test_returns_author_and_their_books_newest_first(client: TestClient):
    old = create_book(client, ["著者A"], title="古い本")
    create_book(client, ["著者A", "著者B"], title="新しい本")

    response = client.get(f"/api/authors/{author_id(client, old, '著者A')}")

    assert response.status_code == 200
    body = response.json()
    assert body["name"] == "著者A"
    assert book_titles(body) == ["新しい本", "古い本"]


def test_does_not_include_other_authors_books(client: TestClient):
    book_id = create_book(client, ["著者A"], title="Aの本")
    create_book(client, ["著者B"], title="Bの本")
    create_book(client, [], title="著者のない本")

    body = client.get(f"/api/authors/{author_id(client, book_id, '著者A')}").json()

    assert book_titles(body) == ["Aの本"]


def test_books_have_all_authors_and_reading_status(client: TestClient):
    book_id = create_book(client, ["著者A", "著者B"])
    client.put(f"/api/books/{book_id}/reading-record", json={"status": "reading"})
    client.put(f"/api/books/{book_id}/disposal", json={"disposed_on": "2026-10-10"})

    body = client.get(f"/api/authors/{author_id(client, book_id, '著者B')}").json()

    # 本の一覧（GET /api/books）の1冊と同じ形で返す
    assert body["books"] == client.get("/api/books").json()
    book = body["books"][0]
    assert [author["name"] for author in book["authors"]] == ["著者A", "著者B"]
    assert book["reading_status"] == "reading"
    assert book["disposed_on"] == "2026-10-10"


def test_unknown_author_returns_404(client: TestClient):
    response = client.get("/api/authors/999")

    assert response.status_code == 404
    assert response.json()["detail"] == [
        {
            "type": "not_found",
            "loc": ["path", "author_id"],
            "msg": "ID 999 の著者は見つかりません",
        }
    ]


def test_author_removed_from_all_books_returns_404(client: TestClient):
    book_id = create_book(client, ["著者A"])
    removed = author_id(client, book_id, "著者A")

    client.put(f"/api/books/{book_id}", json={"title": "本", "authors": ["著者B"]})

    # どの本にもいなくなった著者は消えるので、その著者のページもなくなる
    assert client.get(f"/api/authors/{removed}").status_code == 404


def test_query_count_does_not_grow_with_books(client: TestClient, engine: Engine):
    book_id = create_book(client, ["著者A"], title="本1")
    target = f"/api/authors/{author_id(client, book_id, '著者A')}"
    with count_queries(engine) as few:
        client.get(target)

    for i in range(2, 11):
        create_book(client, ["著者A", f"著者{i}"], title=f"本{i}")
    with count_queries(engine) as many:
        response = client.get(target)

    assert len(response.json()["books"]) == 10
    assert len(many) == len(few)


def test_finding_authors_books_uses_index(client: TestClient, engine: Engine):
    """著者から本を探すとき、book_authors を全部読まずにインデックスで探す"""
    book_id = create_book(client, ["著者A"])
    target = author_id(client, book_id, "著者A")
    with count_queries(engine) as statements:
        client.get(f"/api/authors/{target}")
    # 著者の本を探す SQL（book_authors を author_id で絞る）を取り出す
    [query] = [sql for sql in statements if "book_authors.author_id =" in sql]

    with engine.connect() as connection:
        plan = connection.exec_driver_sql(
            f"EXPLAIN QUERY PLAN {query}", (target,)
        ).all()

    details = [row[-1] for row in plan]
    assert any("ix_book_authors_author_id" in detail for detail in details), details
    assert not any(detail.startswith("SCAN book_authors") for detail in details)
