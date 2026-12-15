import { useCallback } from "react";
import { Link, useParams } from "react-router";
import { fetchAuthorBooks } from "../api/authors.ts";
import BookTable from "../components/BookTable.tsx";
import ErrorMessage from "../components/ErrorMessage.tsx";
import { useApiData } from "../hooks/useApiData.ts";
import { parseId } from "../utils/format.ts";

/** URLの著者が存在しないとき（どの本からも外れた著者や、IDの打ち間違い）の表示 */
function AuthorNotFound() {
  return (
    <>
      <h2>著者が見つかりません</h2>
      <p>
        どの本の著者でもなくなったか、URLに誤りがある可能性があります。
        <Link to="/">本の一覧に戻る</Link>
      </p>
    </>
  );
}

function AuthorBooks({ authorId }: { authorId: number }) {
  const author = useApiData(useCallback(() => fetchAuthorBooks(authorId), [authorId]));

  if (author.status === "loading") {
    return <p>読み込み中…</p>;
  }
  if (author.status === "error") {
    if (author.error.status === 404) {
      return <AuthorNotFound />;
    }
    return <ErrorMessage messages={author.error.details.map((detail) => detail.msg)} />;
  }
  const { name, books } = author.data;
  return (
    <>
      <h2 id="author-books-heading">{name}の本</h2>
      <p>全{books.length}冊</p>
      <BookTable books={books} labelledBy="author-books-heading" />
    </>
  );
}

/** 著者の本の一覧（/authors/:authorId） */
function AuthorPage() {
  const authorId = parseId(useParams().authorId);
  if (authorId === null) {
    return <AuthorNotFound />;
  }
  // 別の著者に移ったら、前の著者の結果を残さないよう作り直す
  return <AuthorBooks key={authorId} authorId={authorId} />;
}

export default AuthorPage;
