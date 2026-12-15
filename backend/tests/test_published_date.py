"""出版日の形をそろえる処理（app/published_date.py）と、登録・更新・DB での扱い"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Book
from app.published_date import normalize_published_date

ERROR_MESSAGE = "出版日は 2024-05-10、2024-05、2024 のような形で入力してください"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("2024", "2024"),
        ("2024-05", "2024-05"),
        ("2024-05-10", "2024-05-10"),
        # 月・日の 0 を省いた形
        ("2024-5", "2024-05"),
        ("2024-5-1", "2024-05-01"),
        # ほかの区切り
        ("2024/5/10", "2024-05-10"),
        ("2024.5", "2024-05"),
        ("2024年5月10日", "2024-05-10"),
        ("2024年5月", "2024-05"),
        ("2024年", "2024"),
        # 区切りなし（openBD の形）
        ("20240510", "2024-05-10"),
        ("202405", "2024-05"),
        # 全角の数字と前後の空白
        (" ２０２４－０５ ", "2024-05"),
        # うるう年の 2 月 29 日
        ("2024-02-29", "2024-02-29"),
    ],
)
def test_normalize(value: str, expected: str):
    assert normalize_published_date(value) == expected


@pytest.mark.parametrize(
    "value",
    [
        "2024-13",  # 13 月
        "2024-00",
        "2023-02-29",  # うるう年でない
        "2024-04-31",
        "0000",
        "24-05",  # 年が 4 桁でない
        "2024-05-10-01",
        "2024年頃",
        "May 2024",
        "2024-5月",  # 区切りがまざっている
        "",
    ],
)
def test_normalize_rejects_unreadable_or_impossible_dates(value: str):
    with pytest.raises(ValueError):
        normalize_published_date(value)


# --- 登録・更新 ---


@pytest.mark.parametrize("method", ["POST", "PUT"])
def test_saved_in_normalized_form(client: TestClient, method: str):
    payload = {"title": "本", "published_date": "2024/5/10"}
    if method == "POST":
        response = client.post("/api/books", json=payload)
    else:
        created = client.post("/api/books", json={"title": "本"}).json()
        response = client.put(f"/api/books/{created['id']}", json=payload)

    assert response.status_code in (200, 201)
    assert response.json()["published_date"] == "2024-05-10"


def test_blank_is_saved_as_null(client: TestClient):
    response = client.post("/api/books", json={"title": "本", "published_date": "  "})

    assert response.json()["published_date"] is None


@pytest.mark.parametrize("method", ["POST", "PUT"])
def test_unreadable_date_is_rejected_in_japanese(client: TestClient, method: str):
    payload = {"title": "本", "published_date": "2024-13"}
    if method == "POST":
        response = client.post("/api/books", json=payload)
    else:
        created = client.post("/api/books", json={"title": "本"}).json()
        response = client.put(f"/api/books/{created['id']}", json=payload)

    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", "published_date"]
    assert error["msg"] == ERROR_MESSAGE


def test_books_can_be_sorted_by_published_date_as_text(client: TestClient):
    """そろえた形なら、文字列のまま並べても日付の順になる"""
    for value in ("2024-05-10", "1990", "2024-05", "2023-12-31"):
        client.post("/api/books", json={"title": value, "published_date": value})

    dates = sorted(book["published_date"] for book in client.get("/api/books").json())

    assert dates == ["1990", "2023-12-31", "2024-05", "2024-05-10"]


# --- DB の制約 ---


@pytest.mark.parametrize("value", ["2024", "2024-05", "2024-05-10", None])
def test_db_accepts_normalized_forms(session: Session, value: str | None):
    session.add(Book(title="本", published_date=value))
    session.commit()


@pytest.mark.parametrize("value", ["2024/05/10", "2024-5", "1990.4", "令和6年"])
def test_db_rejects_other_forms(session: Session, value: str):
    # API を通さずに DB へ直接入れても、形の違う値は入らない
    session.add(Book(title="本", published_date=value))

    with pytest.raises(IntegrityError):
        session.commit()
