import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import App from "../App.tsx";
import { fetchMe, login, logout, type MeResponse } from "../api/auth.ts";
import { fetchBooks } from "../api/books.ts";
import { ApiError, apiRequest } from "../api/client.ts";
import { fetchHealth } from "../api/health.ts";
import { fetchTsundoku } from "../api/tsundoku.ts";

vi.mock("../api/auth.ts", () => ({
  fetchMe: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}));
vi.mock("../api/health.ts", () => ({
  fetchHealth: vi.fn(),
}));
vi.mock("../api/books.ts", () => ({
  fetchBooks: vi.fn(),
}));
vi.mock("../api/tsundoku.ts", () => ({
  fetchTsundoku: vi.fn(),
}));

const DISABLED: MeResponse = { auth_enabled: false, authenticated: true, username: null };
const LOGGED_OUT: MeResponse = { auth_enabled: true, authenticated: false, username: null };
const LOGGED_IN: MeResponse = { auth_enabled: true, authenticated: true, username: "demo" };

function apiError(status: number, type: string, msg: string): ApiError {
  return new ApiError(status, [{ type, loc: [], msg }]);
}

/** 今の URL を表示する（ログインの後にどこへ戻ったかを確かめる） */
function CurrentLocation() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderApp(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <CurrentLocation />
    </MemoryRouter>,
  );
}

async function fillAndSubmit(username: string, password: string) {
  const user = userEvent.setup();
  if (username) await user.type(screen.getByLabelText(/^ID/), username);
  if (password) await user.type(screen.getByLabelText(/^パスワード/), password);
  await user.click(screen.getByRole("button", { name: "ログイン" }));
}

// 前のテストの設定を消してから、テストごとに設定し直す。
// afterEach で消すと、画面の後片付け（アンマウント）より先に消え、その間に動いた
// 画面が、戻り値のない偽物の API を呼んで失敗することがある
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchHealth).mockResolvedValue({ status: "ok", demo: false });
  vi.mocked(fetchTsundoku).mockResolvedValue([]);
  vi.mocked(fetchBooks).mockResolvedValue([]);
});

describe("ログイン機能が無効な環境（手元）", () => {
  it("ログインなしで画面を使え、ログアウトのボタンは出さない", async () => {
    vi.mocked(fetchMe).mockResolvedValue(DISABLED);
    renderApp("/");

    expect(await screen.findByRole("heading", { name: "本の一覧" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ログアウト" })).not.toBeInTheDocument();
  });

  it("/login を開いても本の一覧に移る", async () => {
    vi.mocked(fetchMe).mockResolvedValue(DISABLED);
    renderApp("/login");

    expect(await screen.findByRole("heading", { name: "本の一覧" })).toBeInTheDocument();
  });
});

describe("ログインしていないとき", () => {
  it("確かめている間は、画面を出さない", () => {
    vi.mocked(fetchMe).mockReturnValue(new Promise(() => {}));
    renderApp("/");

    expect(screen.getByText("ログインの状態を確かめています…")).toBeInTheDocument();
    expect(fetchBooks).not.toHaveBeenCalled();
  });

  it("ログインの画面に移り、ログインしたら元の画面に戻る", async () => {
    vi.mocked(fetchMe).mockResolvedValueOnce(LOGGED_OUT).mockResolvedValueOnce(LOGGED_IN);
    vi.mocked(login).mockResolvedValue();
    renderApp("/tsundoku");

    expect(await screen.findByRole("heading", { name: "ログイン" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/login?next=%2Ftsundoku");
    expect(screen.queryByRole("navigation", { name: "メインメニュー" })).not.toBeInTheDocument();

    await fillAndSubmit("demo", "secret password");

    expect(await screen.findByRole("heading", { name: "積読" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/tsundoku");
    expect(login).toHaveBeenCalledWith("demo", "secret password");
    expect(screen.getByText("demo でログイン中")).toBeInTheDocument();
  });

  it("next がほかのサイトを指していたら、本の一覧に戻る", async () => {
    vi.mocked(fetchMe).mockResolvedValueOnce(LOGGED_OUT).mockResolvedValueOnce(LOGGED_IN);
    vi.mocked(login).mockResolvedValue();
    renderApp("/login?next=//evil.example");

    await screen.findByRole("heading", { name: "ログイン" });
    await fillAndSubmit("demo", "secret password");

    expect(await screen.findByRole("heading", { name: "本の一覧" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/);
  });

  it("ID かパスワードが違えば、メッセージを出してパスワードを消す", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_OUT);
    vi.mocked(login).mockRejectedValue(
      apiError(401, "invalid_credentials", "ID かパスワードが違います"),
    );
    renderApp("/login");
    await screen.findByRole("heading", { name: "ログイン" });

    await fillAndSubmit("demo", "wrong password");

    expect(await screen.findByRole("alert")).toHaveTextContent("ID かパスワードが違います");
    expect(screen.getByLabelText(/^パスワード/)).toHaveValue("");
    expect(screen.getByLabelText(/^ID/)).toHaveValue("demo");
    expect(screen.getByRole("button", { name: "ログイン" })).toBeEnabled();
  });

  it("失敗が多すぎるときのメッセージを出す", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_OUT);
    const msg = "ログインの失敗が多すぎます。しばらく待ってからやり直してください";
    vi.mocked(login).mockRejectedValue(apiError(429, "too_many_attempts", msg));
    renderApp("/login");
    await screen.findByRole("heading", { name: "ログイン" });

    await fillAndSubmit("demo", "secret password");

    expect(await screen.findByRole("alert")).toHaveTextContent(msg);
  });

  it("入力が空なら送らない", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_OUT);
    renderApp("/login");
    await screen.findByRole("heading", { name: "ログイン" });

    await fillAndSubmit("demo", "");

    expect(screen.getByRole("alert")).toHaveTextContent("ID とパスワードを入力してください");
    expect(login).not.toHaveBeenCalled();
  });

  it("送信中はボタンを押せない", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_OUT);
    vi.mocked(login).mockReturnValue(new Promise(() => {}));
    renderApp("/login");
    await screen.findByRole("heading", { name: "ログイン" });

    await fillAndSubmit("demo", "secret password");

    expect(screen.getByRole("button", { name: "ログイン中…" })).toBeDisabled();
  });
});

describe("ログインしているとき", () => {
  it("ログアウトすると、ログインの画面に移る", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_IN);
    vi.mocked(logout).mockResolvedValue();
    const user = userEvent.setup();
    renderApp("/");

    await user.click(await screen.findByRole("button", { name: "ログアウト" }));

    expect(await screen.findByRole("heading", { name: "ログイン" })).toBeInTheDocument();
    expect(logout).toHaveBeenCalledOnce();
  });

  it("API が 401 を返したら（ログインが切れた）、ログインの画面に移る", async () => {
    vi.mocked(fetchMe).mockResolvedValue(LOGGED_IN);
    // 本物の client.ts を通し、401 で AuthProvider に知らせる流れを確かめる
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { detail: [{ type: "not_authenticated", loc: [], msg: "ログインしてください" }] },
            { status: 401 },
          ),
        ),
    );
    vi.mocked(fetchBooks).mockImplementation(() => apiRequest("/books", z.array(z.never())));
    renderApp("/?sort=title");

    expect(await screen.findByRole("heading", { name: "ログイン" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/login?next=%2F%3Fsort%3Dtitle");
    vi.unstubAllGlobals();
  });
});
