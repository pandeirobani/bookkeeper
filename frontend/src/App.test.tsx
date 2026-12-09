import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import App from "./App.tsx";
import { fetchHealth } from "./api/health.ts";

// ログイン機能が無効な環境（手元）。ログインの流れは auth/login.test.tsx で確かめる
vi.mock("./api/auth.ts", () => ({
  fetchMe: vi.fn().mockResolvedValue({ auth_enabled: false, authenticated: true, username: null }),
}));
vi.mock("./api/health.ts", () => ({
  fetchHealth: vi.fn().mockResolvedValue({ status: "ok", demo: false }),
}));
vi.mock("./api/books.ts", () => ({
  fetchBooks: vi.fn().mockResolvedValue([]),
}));
vi.mock("./api/expenses.ts", () => ({
  fetchYearlyExpenses: vi.fn().mockResolvedValue([]),
  fetchYearExpenses: vi.fn().mockResolvedValue({ year: 2026, total: 0, count: 0, months: [] }),
}));
vi.mock("./api/tsundoku.ts", () => ({
  fetchTsundoku: vi.fn().mockResolvedValue([]),
}));

/** ログインの状態を確かめ終えるまで待つ */
async function renderApp(path = "/") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText("ログインの状態を確かめています…")).not.toBeInTheDocument();
  });
}

describe("App", () => {
  it("アプリ名の見出しを表示する", async () => {
    await renderApp();

    expect(screen.getByRole("heading", { level: 1, name: "BookKeeper" })).toBeInTheDocument();
  });

  it("バックエンドとの疎通状態を表示する", async () => {
    await renderApp();

    expect(await screen.findByText("バックエンド：接続OK")).toBeInTheDocument();
  });

  it("手元（デモ環境でない）では、デモ環境の注意書きを出さない", async () => {
    await renderApp();

    await screen.findByText("バックエンド：接続OK");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("デモ環境では、データが初期化されることを知らせる", async () => {
    vi.mocked(fetchHealth).mockResolvedValueOnce({ status: "ok", demo: true });
    await renderApp();

    expect(await screen.findByRole("note")).toHaveTextContent(
      "デモ環境です。登録したデータは、平日の毎朝初期化されます",
    );
  });

  it("/ では本の一覧を表示し、メニューの「本の一覧」を選択中にする", async () => {
    await renderApp("/");

    expect(screen.getByRole("heading", { level: 2, name: "本の一覧" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "本の一覧" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "本を登録" })).not.toHaveAttribute("aria-current");
  });

  it("メニューのリンクで画面を切り替える", async () => {
    const user = userEvent.setup();
    await renderApp("/");

    await user.click(screen.getByRole("link", { name: "本を登録" }));

    expect(screen.getByRole("heading", { level: 2, name: "本を登録" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "本を登録" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "本の一覧" })).not.toHaveAttribute("aria-current");
  });

  it("メニューの「積読」から積読の画面に移れる", async () => {
    const user = userEvent.setup();
    await renderApp("/");

    await user.click(screen.getByRole("link", { name: "積読" }));

    expect(screen.getByRole("heading", { level: 2, name: "積読" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "積読" })).toHaveAttribute("aria-current", "page");
  });

  it("メニューの「書籍費」から書籍費の画面に移れる", async () => {
    const user = userEvent.setup();
    await renderApp("/");

    await user.click(screen.getByRole("link", { name: "書籍費" }));

    expect(screen.getByRole("heading", { level: 2, name: "書籍費" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "書籍費" })).toHaveAttribute("aria-current", "page");
  });

  it("存在しないURLでは「ページが見つかりません」を表示する", async () => {
    const user = userEvent.setup();
    await renderApp("/unknown");

    expect(screen.getByRole("heading", { name: "ページが見つかりません" })).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "本の一覧に戻る" }));
    expect(screen.getByRole("heading", { level: 2, name: "本の一覧" })).toBeInTheDocument();
  });
});
