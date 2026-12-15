import { z } from "zod";
import { READING_STATUSES } from "./readingRecords.ts";

// 本の応答の形。books.ts と authors.ts の両方で使うので分けておく
// （テストで books.ts をモックに差し替えても、authors.ts が使えるように）

// バックエンドの AuthorResponse と同じ形
const authorSchema = z.object({
  id: z.number().int(),
  name: z.string(),
});

export type Author = z.infer<typeof authorSchema>;

// バックエンドの BookResponse（backend/app/schemas.py）と同じ形
export const bookSchema = z.object({
  id: z.number().int(),
  isbn: z.string().nullable(),
  title: z.string(),
  /** 著者。並び順どおり。著者のない本は空の配列。送るとき（BookInput）は名前だけ */
  authors: z.array(authorSchema),
  publisher: z.string().nullable(),
  // YYYY・YYYY-MM・YYYY-MM-DD のどれか。日や月がないことがあるので、日付としては扱わない
  published_date: z.string().nullable(),
  list_price: z.number().int().nullable(),
  cover_image_url: z.string().nullable(),
  // 日付だけの値（YYYY-MM-DD）。タイムゾーンを持たないので文字列のまま扱う
  disposed_on: z.iso.date().nullable(),
  // UTCの日時（末尾が Z）
  created_at: z.iso.datetime(),
});

export type Book = z.infer<typeof bookSchema>;

// バックエンドの BookListItemResponse と同じ形。書籍一覧では、読書状態で絞り込めるよう読書状態も受け取る
export const bookListItemSchema = bookSchema.extend({
  /** APIから登録した本には必ずある。null はDBを直接変更して読書記録がない場合だけ */
  reading_status: z.enum(READING_STATUSES).nullable(),
});

export type BookListItem = z.infer<typeof bookListItemSchema>;
