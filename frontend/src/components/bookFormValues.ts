import type { Book, BookInput } from "../api/books.ts";
import type { IsbnLookupResult } from "../api/isbnLookup.ts";
import { toIntegerInput } from "../utils/input.ts";

export const BOOK_FIELDS = [
  "title",
  "isbn",
  "authors",
  "publisher",
  "published_date",
  "list_price",
  "cover_image_url",
] as const;

export type BookField = (typeof BOOK_FIELDS)[number];

/** 著者のほかの、1つの入力欄で入れる項目 */
export type TextBookField = Exclude<BookField, "authors">;

/** 1冊の著者の人数の上限。バックエンドの MAX_AUTHORS と同じ */
export const MAX_AUTHORS = 20;

/**
 * 著者の入力欄1行。key は、並べ替えや削除をしても行を見分けられるようにする目印
 * （React の key と、フォーカスを移す先を決めるのに使う）
 */
export type AuthorRow = { key: number; name: string };

let nextAuthorRowKey = 0;

/** 新しい著者の行を作る */
export function newAuthorRow(name = ""): AuthorRow {
  nextAuthorRowKey += 1;
  return { key: nextAuthorRowKey, name };
}

/** 著者の名前の並びを行にする。著者がいなければ、空の行を1つ出す */
function toAuthorRows(authors: readonly string[]): AuthorRow[] {
  return authors.length === 0 ? [newAuthorRow()] : authors.map((name) => newAuthorRow(name));
}

/** 入力欄の値。著者は1人1行、そのほかは入力したままの文字列で持つ */
export type BookFormValues = Record<TextBookField, string> & { authors: AuthorRow[] };

/** 新しく登録するときの入力欄の値。著者の行は1つ */
export function emptyBookFormValues(): BookFormValues {
  return {
    title: "",
    isbn: "",
    authors: [newAuthorRow()],
    publisher: "",
    published_date: "",
    list_price: "",
    cover_image_url: "",
  };
}

/** 登録済みの本の値を、編集フォームの初期値にする。NULLは空欄にする */
export function toBookFormValues(book: Book): BookFormValues {
  return {
    title: book.title,
    isbn: book.isbn ?? "",
    authors: toAuthorRows(book.authors.map((author) => author.name)),
    publisher: book.publisher ?? "",
    published_date: book.published_date ?? "",
    list_price: book.list_price === null ? "" : String(book.list_price),
    cover_image_url: book.cover_image_url ?? "",
  };
}

/**
 * ISBNから取得した書誌情報を、入力欄の値に重ねる。
 * 取得できた項目だけを上書きし、取得できなかった（null の）項目は入力済みの値を残す
 * （docs/openbd.md の「編集画面で取得し直すとき」）。
 * 著者は、取得できれば行をすべて置き換え、取得できなければ入力済みの行を残す
 */
export function applyIsbnLookupResult(
  values: BookFormValues,
  result: IsbnLookupResult,
): BookFormValues {
  return {
    // ISBN-13にそろえた値にする
    isbn: result.isbn,
    title: result.title ?? values.title,
    authors: result.authors.length === 0 ? values.authors : toAuthorRows(result.authors),
    publisher: result.publisher ?? values.publisher,
    published_date: result.published_date ?? values.published_date,
    list_price: result.list_price === null ? values.list_price : String(result.list_price),
    cover_image_url: result.cover_image_url ?? values.cover_image_url,
  };
}

/**
 * 入力欄の値を、APIに送る値にする。文字列の項目の検証や空欄の扱いはサーバーに任せる。
 * 著者は、空（空白だけ）の行を除いて、名前を並び順どおりに送る
 */
export function toBookInput(values: BookFormValues): BookInput {
  return {
    ...values,
    authors: values.authors.map((row) => row.name).filter((name) => name.trim() !== ""),
    list_price: toIntegerInput(values.list_price),
  };
}
