import { z } from "zod";
import { type ApiError, apiRequest, apiRequestWithoutContent } from "./client.ts";
import { type Book, type BookListItem, bookListItemSchema, bookSchema } from "./bookSchemas.ts";

export type { Author, Book, BookListItem } from "./bookSchemas.ts";

/**
 * 書籍の登録・更新で送る値。入力欄の値をそのまま送り、検証はサーバーに任せる。
 * 空文字はサーバーがNULLにする
 */
export type BookInput = {
  title: string;
  isbn: string;
  /** 著者の名前を並び順どおりに。空白だけの名前などの検証はサーバーに任せる */
  authors: string[];
  publisher: string;
  published_date: string;
  /** 数字だけなら数値、空欄なら null。それ以外は文字列のまま送り、サーバーのエラーを出す */
  list_price: number | string | null;
  cover_image_url: string;
};

/** 書籍を新しく登録した順に、読書状態と一緒に全件取得する */
export function fetchBooks(): Promise<BookListItem[]> {
  return apiRequest("/books", z.array(bookListItemSchema));
}

export function fetchBook(bookId: number): Promise<Book> {
  return apiRequest(`/books/${bookId}`, bookSchema);
}

export function createBook(input: BookInput): Promise<Book> {
  return apiRequest("/books", bookSchema, { method: "POST", body: input });
}

/** 書誌情報を置き換える。手放した日と読書記録は変わらない */
export function updateBook(bookId: number, input: BookInput): Promise<Book> {
  return apiRequest(`/books/${bookId}`, bookSchema, { method: "PUT", body: input });
}

/**
 * 手放した日を設定する。null を送ると手元に戻す。
 * disposedOn は日付（YYYY-MM-DD）。空文字はサーバーが日付の形式の誤りとして扱う
 */
export function updateDisposal(bookId: number, disposedOn: string | null): Promise<Book> {
  return apiRequest(`/books/${bookId}/disposal`, bookSchema, {
    method: "PUT",
    body: { disposed_on: disposedOn },
  });
}

/** 書籍を削除する。読書記録と購入記録も一緒に削除される */
export function deleteBook(bookId: number): Promise<void> {
  return apiRequestWithoutContent(`/books/${bookId}`, { method: "DELETE" });
}

/** ISBNの重複（409）のエラーから、登録済みの本のIDを取り出す。重複のエラーでなければ null */
export function findConflictingBookId(error: ApiError): number | null {
  for (const detail of error.details) {
    const bookId = detail.ctx?.book_id;
    if (detail.type === "already_exists" && typeof bookId === "number") {
      return bookId;
    }
  }
  return null;
}
