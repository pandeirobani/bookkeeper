import { describe, expect, it } from "vitest";
import { makeBook } from "../test/fixtures.ts";
import type { IsbnLookupResult } from "../api/isbnLookup.ts";
import {
  applyIsbnLookupResult,
  EMPTY_BOOK_FORM_VALUES,
  toBookFormValues,
  splitAuthorNames,
  toBookInput,
} from "./bookFormValues.ts";

describe("toBookInput", () => {
  it("文字列の項目は入力したまま送る", () => {
    const values = { ...EMPTY_BOOK_FORM_VALUES, title: " テスト書籍 ", isbn: "978-4-00-310101-8" };

    expect(toBookInput(values)).toEqual({ ...values, authors: [], list_price: null });
  });

  it("著者の入力欄は、カンマで区切った名前の並びにして送る", () => {
    const values = { ...EMPTY_BOOK_FORM_VALUES, authors: "著者B, 著者A" };

    expect(toBookInput(values).authors).toEqual(["著者B", "著者A"]);
  });

  // 変換の細かい場合分けは utils/input.test.ts で確かめる
  it.each([
    ["１９８０", 1980],
    ["", null],
    ["千円", "千円"],
  ])("定価 %j は整数の入力欄として変換し、%j として送る", (listPrice, expected) => {
    const values = { ...EMPTY_BOOK_FORM_VALUES, list_price: listPrice };

    expect(toBookInput(values).list_price).toBe(expected);
  });
});

describe("toBookFormValues", () => {
  it("登録済みの本の値を入力欄の値にし、NULLは空欄にする", () => {
    const book = makeBook({ authors: [], cover_image_url: null });

    expect(toBookFormValues(book)).toEqual({
      title: "テスト書籍",
      isbn: "9784003101018",
      authors: "",
      publisher: "テスト出版",
      published_date: "2024-05",
      list_price: "1980",
      cover_image_url: "",
    });
  });

  it("著者はカンマで区切って1つの入力欄に入れる", () => {
    const book = makeBook({ authors: ["著者A", "著者B"] });

    expect(toBookFormValues(book).authors).toBe("著者A, 著者B");
  });

  it("定価がなければ空欄にする", () => {
    expect(toBookFormValues(makeBook({ list_price: null })).list_price).toBe("");
  });
});

describe("applyIsbnLookupResult", () => {
  const RESULT: IsbnLookupResult = {
    isbn: "9784480683212",
    title: "９９％の人が速くなる走り方",
    authors: ["平岩時雄"],
    publisher: "筑摩書房",
    published_date: "2018-05-08",
    list_price: 924,
    cover_image_url: "https://cover.openbd.jp/9784480683212.jpg",
  };

  it("取得できた項目を入力欄の値にする。定価は文字列にする", () => {
    const values = { ...EMPTY_BOOK_FORM_VALUES, isbn: "4-480-68321-6" };

    expect(applyIsbnLookupResult(values, RESULT)).toEqual({
      title: "９９％の人が速くなる走り方",
      isbn: "9784480683212",
      authors: "平岩時雄",
      publisher: "筑摩書房",
      published_date: "2018-05-08",
      list_price: "924",
      cover_image_url: "https://cover.openbd.jp/9784480683212.jpg",
    });
  });

  it("取得できた項目は、入力済みの値を上書きする", () => {
    const values = toBookFormValues(makeBook());

    expect(applyIsbnLookupResult(values, RESULT)).toMatchObject({
      title: "９９％の人が速くなる走り方",
      list_price: "924",
    });
  });

  it("取得できなかった（null の）項目は、入力済みの値を残す", () => {
    const values = toBookFormValues(makeBook());
    const partial: IsbnLookupResult = {
      ...RESULT,
      title: null,
      authors: [],
      publisher: null,
      published_date: null,
      list_price: null,
      cover_image_url: null,
    };

    expect(applyIsbnLookupResult(values, partial)).toEqual({
      ...values,
      isbn: "9784480683212",
    });
  });
});

describe("splitAuthorNames", () => {
  it.each([
    ["著者A", ["著者A"]],
    ["著者A,著者B", ["著者A", "著者B"]],
    [" 著者A ， 著者B ", ["著者A", "著者B"]], // 全角のカンマと前後の空白
    ["著者A,,著者B,", ["著者A", "著者B"]], // 空の名前は除く
    ["", []],
    [" , ", []],
  ])("%j を %j にする", (value, expected) => {
    expect(splitAuthorNames(value)).toEqual(expected);
  });
});
