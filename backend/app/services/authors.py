"""本と著者の結び付きを変える処理。API・サンプルデータ・デモの初期化から使う

著者は名前で見分ける（同じ名前は同じ著者）。どの本にも結び付かなくなった著者は、
残しておく理由がないので消す
"""

from sqlalchemy import delete, exists, select
from sqlalchemy.orm import Session

from app.models import Author, Book, BookAuthor


def set_book_authors(session: Session, book: Book, names: list[str]) -> None:
    """本の著者を names（並び順どおり）に置き換える。commit はしない。

    names は検証済み（空白でない・重複しない）であること。
    まだない名前の著者は作る。外れた著者がどの本にもなくなっても、ここでは消さない
    （消すのは delete_orphan_authors）
    """
    # 古い結び付きを先に DB から消す。同じ flush で消すのと足すのを行うと、
    # SQLAlchemy は足す方を先に実行し、(book_id, position) の主キーがぶつかる
    if book.author_links:
        book.author_links.clear()
        session.flush()

    authors_by_name = _get_or_create_authors(session, names)
    book.author_links.extend(
        BookAuthor(position=position, author=authors_by_name[name])
        for position, name in enumerate(names)
    )


def _get_or_create_authors(session: Session, names: list[str]) -> dict[str, Author]:
    """名前ごとの著者を返す。ないものは作ってセッションに足す。

    1人ずつ探すと人数分の SQL が走るので、IN でまとめて1回で探す
    """
    if not names:
        return {}
    existing = session.scalars(select(Author).where(Author.name.in_(names)))
    authors_by_name = {author.name: author for author in existing}
    for name in names:
        if name not in authors_by_name:
            author = Author(name=name)
            session.add(author)
            authors_by_name[name] = author
    return authors_by_name


def delete_orphan_authors(session: Session) -> None:
    """どの本にも結び付いていない著者を消す。commit はしない"""
    session.flush()
    session.execute(
        delete(Author).where(~exists().where(BookAuthor.author_id == Author.id))
    )
