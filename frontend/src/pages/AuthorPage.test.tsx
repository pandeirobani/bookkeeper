import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AuthorBooks, fetchAuthorBooks } from "../api/authors.ts";
import { ApiError } from "../api/client.ts";
import { makeAuthors, makeBook } from "../test/fixtures.ts";
import AuthorPage from "./AuthorPage.tsx";

vi.mock("../api/authors.ts", () => ({
  fetchAuthorBooks: vi.fn(),
}));

function renderPage(path = "/authors/1") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/authors/:authorId" element={<AuthorPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const AUTHOR_BOOKS: AuthorBooks = {
  id: 5,
  name: "村上春樹",
  books: [
    {
      ...makeBook({ id: 2, title: "海辺のカフカ", authors: makeAuthors("村上春樹") }),
      reading_status: "reading",
    },
    {
      ...makeBook({
        id: 1,
        title: "ノルウェイの森",
        authors: makeAuthors("村上春樹", "訳者X"),
        disposed_on: "2026-10-10",
      }),
      reading_status: "finished",
    },
  ],
};

describe("AuthorPage", () => {
  afterEach(() => {
    vi.mocked(fetchAuthorBooks).mockReset();
  });

  it("URLのIDの著者を取得し、著者名と本の数と本の表を出す", async () => {
    vi.mocked(fetchAuthorBooks).mockResolvedValue(AUTHOR_BOOKS);
    renderPage("/authors/5");

    expect(
      await screen.findByRole("heading", { level: 2, name: "村上春樹の本" }),
    ).toBeInTheDocument();
    expect(fetchAuthorBooks).toHaveBeenCalledWith(5);
    expect(screen.getByText("全2冊")).toBeInTheDocument();

    const table = screen.getByRole("table", { name: "村上春樹の本" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual([
      "海辺のカフカ",
      "ノルウェイの森",
    ]);
    expect(within(rows[1]).getByText("村上春樹、訳者X")).toBeInTheDocument();
    expect(within(rows[1]).getByText("読了")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "海辺のカフカ" })).toHaveAttribute(
      "href",
      "/books/2",
    );
  });

  it("著者がいなければ、見つからないことを伝える", async () => {
    vi.mocked(fetchAuthorBooks).mockRejectedValue(
      new ApiError(404, [
        { type: "not_found", loc: ["path", "author_id"], msg: "ID 9 の著者は見つかりません" },
      ]),
    );
    renderPage("/authors/9");

    expect(
      await screen.findByRole("heading", { level: 2, name: "著者が見つかりません" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "本の一覧に戻る" })).toHaveAttribute("href", "/");
  });

  it("IDとして読めないURLは、取得せずに見つからないことを伝える", () => {
    renderPage("/authors/abc");

    expect(
      screen.getByRole("heading", { level: 2, name: "著者が見つかりません" }),
    ).toBeInTheDocument();
    expect(fetchAuthorBooks).not.toHaveBeenCalled();
  });

  it("取得に失敗したら、エラーのメッセージを出す", async () => {
    vi.mocked(fetchAuthorBooks).mockRejectedValue(
      new ApiError(0, [{ type: "network_error", loc: [], msg: "サーバーに接続できません" }]),
    );
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("サーバーに接続できません");
  });
});
