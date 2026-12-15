from fastapi import APIRouter, status
from sqlalchemy import select

from app.errors import api_error
from app.models import Author, Book, BookAuthor
from app.routers.books import (
    IdPath,
    SessionDep,
    select_book_list_items,
    to_book_list_items,
)
from app.schemas import AuthorBooksResponse

router = APIRouter(prefix="/api/authors", tags=["authors"])


@router.get("/{author_id}")
def get_author_books(author_id: IdPath, session: SessionDep) -> AuthorBooksResponse:
    """著者1人と、その著者の本を新しく登録した順に返す"""
    author = session.get(Author, author_id)
    if author is None:
        raise api_error(
            status.HTTP_404_NOT_FOUND,
            "not_found",
            ["path", "author_id"],
            f"ID {author_id} の著者は見つかりません",
        )
    # book_authors.author_id のインデックスで、この著者の結び付きだけを読む
    author_book_ids = select(BookAuthor.book_id).where(
        BookAuthor.author_id == author_id
    )
    rows = session.execute(select_book_list_items().where(Book.id.in_(author_book_ids)))
    return AuthorBooksResponse(
        id=author.id, name=author.name, books=to_book_list_items(rows)
    )
