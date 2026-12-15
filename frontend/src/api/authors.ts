import { z } from "zod";
import { bookListItemSchema } from "./bookSchemas.ts";
import { apiRequest } from "./client.ts";

// バックエンドの AuthorBooksResponse（backend/app/schemas.py）と同じ形
const authorBooksSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  /** その著者の本。新しく登録した順。本の一覧の1冊と同じ形 */
  books: z.array(bookListItemSchema),
});

export type AuthorBooks = z.infer<typeof authorBooksSchema>;

/** 著者と、その著者の本を取得する */
export function fetchAuthorBooks(authorId: number): Promise<AuthorBooks> {
  return apiRequest(`/authors/${authorId}`, authorBooksSchema);
}
