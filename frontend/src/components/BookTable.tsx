import { Link } from "react-router";
import type { BookListItem } from "../api/books.ts";
import { READING_STATUS_LABELS } from "../api/readingRecords.ts";
import { formatDate } from "../utils/date.ts";
import { authorNames, formatAuthors } from "../utils/format.ts";
import styles from "./BookTable.module.css";

type Props = {
  books: BookListItem[];
  /** 表の名前にする見出しの id */
  labelledBy: string;
};

/** 本の表。本の一覧と、著者の本の一覧で使う */
function BookTable({ books, labelledBy }: Props) {
  return (
    <table className={styles.table} aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">書名</th>
          <th scope="col">著者</th>
          <th scope="col">出版社</th>
          <th scope="col">出版日</th>
          <th scope="col">状態</th>
          <th scope="col">手放した日</th>
        </tr>
      </thead>
      <tbody>
        {books.map((book) => (
          // 手放した本も一覧に残し、薄く表示して区別する
          <tr key={book.id} className={book.disposed_on === null ? undefined : styles.disposed}>
            <th scope="row" className={styles.title}>
              <Link to={`/books/${book.id}`}>{book.title}</Link>
            </th>
            <td>{formatAuthors(authorNames(book.authors))}</td>
            <td>{book.publisher}</td>
            <td>{book.published_date}</td>
            {/* 読書記録がない本（DBを直接変更した場合）は空欄にする */}
            <td className={styles.nowrap}>
              {book.reading_status === null ? null : READING_STATUS_LABELS[book.reading_status]}
            </td>
            <td>{book.disposed_on === null ? null : formatDate(book.disposed_on)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default BookTable;
