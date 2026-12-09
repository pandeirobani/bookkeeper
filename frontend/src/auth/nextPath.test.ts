import { describe, expect, it } from "vitest";
import { loginPath, safeNextPath } from "./nextPath.ts";

describe("safeNextPath", () => {
  it.each(["/", "/books/1", "/books/1/edit", "/expenses?year=2026"])(
    "アプリの中のパス %s はそのまま返す",
    (path) => {
      expect(safeNextPath(path)).toBe(path);
    },
  );

  it.each([
    null,
    "",
    "books/1",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "/login",
    "/login?next=/books",
  ])("ほかのサイトを指しうる値やログインの画面 %s は / にする", (path) => {
    expect(safeNextPath(path)).toBe("/");
  });
});

describe("loginPath", () => {
  it("今の画面を next に入れる", () => {
    expect(loginPath("/books/1?tab=a")).toBe("/login?next=%2Fbooks%2F1%3Ftab%3Da");
  });

  it("本の一覧からなら next を付けない", () => {
    expect(loginPath("/")).toBe("/login");
  });
});
