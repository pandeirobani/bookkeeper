import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAuthorBooks } from "./authors.ts";
import { ApiError } from "./client.ts";

const AUTHOR_BOOKS = {
  id: 5,
  name: "著者A",
  books: [
    {
      id: 1,
      isbn: null,
      title: "テスト書籍",
      authors: [{ id: 5, name: "著者A" }],
      publisher: null,
      published_date: null,
      list_price: null,
      cover_image_url: null,
      disposed_on: null,
      created_at: "2026-10-12T03:00:00Z",
      reading_status: "unread",
    },
  ],
};

describe("fetchAuthorBooks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("/api/authors/{id} を呼び、著者とその著者の本を返す", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(AUTHOR_BOOKS));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchAuthorBooks(5)).resolves.toEqual(AUTHOR_BOOKS);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/authors/5",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("著者が名前だけ（ID なし）の応答は受け付けない", async () => {
    const namesOnly = {
      ...AUTHOR_BOOKS,
      books: [{ ...AUTHOR_BOOKS.books[0], authors: ["著者A"] }],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(namesOnly)));

    await expect(fetchAuthorBooks(5)).rejects.toBeInstanceOf(ApiError);
  });
});
