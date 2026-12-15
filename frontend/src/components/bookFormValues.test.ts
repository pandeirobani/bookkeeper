import { describe, expect, it } from "vitest";
import { makeAuthors, makeBook } from "../test/fixtures.ts";
import type { IsbnLookupResult } from "../api/isbnLookup.ts";
import {
  applyIsbnLookupResult,
  type BookFormValues,
  emptyBookFormValues,
  newAuthorRow,
  toBookFormValues,
  toBookInput,
} from "./bookFormValues.ts";

/** 著者の行の名前だけを並べる（行の key は比べない） */
function authorNames(values: BookFormValues): string[] {
  return values.authors.map((row) => row.name);
}

/** 著者の名前から、入力欄の値を作る */
function withAuthors(...names: string[]): BookFormValues {
  return { ...emptyBookFormValues(), authors: names.map((name) => newAuthorRow(name)) };
}

describe("emptyBookFormValues", () => {
  it("新しく登録するときは、著者の空の行を1つ出す", () => {
    expect(authorNames(emptyBookFormValues())).toEqual([""]);
  });
});

describe("toBookInput", () => {
  it("文字列の項目は入力したまま送る", () => {
    const values = {
      ...emptyBookFormValues(),
      title: " テスト書籍 ",
      isbn: "978-4-00-310101-8",
    };

    const { authors, ...rest } = values;
    expect(toBookInput(values)).toEqual({ ...rest, authors: [], list_price: null });
    expect(authors).toHaveLength(1);
  });

  it("著者は行の並びどおりに、名前の配列にして送る", () => {
    expect(toBookInput(withAuthors("著者B", "著者A")).authors).toEqual(["著者B", "著者A"]);
  });

  it("空や空白だけの行は送らない", () => {
    expect(toBookInput(withAuthors("", "著者A", "　 ", "著者B")).authors).toEqual([
      "著者A",
      "著者B",
    ]);
  });

  it("名前にカンマを含む著者も、1人のまま送る", () => {
    expect(toBookInput(withAuthors("Martin Luther King, Jr.")).authors).toEqual([
      "Martin Luther King, Jr.",
    ]);
  });

  // 変換の細かい場合分けは utils/input.test.ts で確かめる
  it.each([
    ["１９８０", 1980],
    ["", null],
    ["千円", "千円"],
  ])("定価 %j は整数の入力欄として変換し、%j として送る", (listPrice, expected) => {
    const values = { ...emptyBookFormValues(), list_price: listPrice };

    expect(toBookInput(values).list_price).toBe(expected);
  });
});

describe("toBookFormValues", () => {
  it("登録済みの本の値を入力欄の値にし、NULLは空欄にする", () => {
    const book = makeBook({ cover_image_url: null });

    const { authors, ...rest } = toBookFormValues(book);
    expect(rest).toEqual({
      title: "テスト書籍",
      isbn: "9784003101018",
      publisher: "テスト出版",
      published_date: "2024-05",
      list_price: "1980",
      cover_image_url: "",
    });
    expect(authors.map((row) => row.name)).toEqual(["著者A", "著者B"]);
  });

  it("著者のいない本は、空の行を1つ出す", () => {
    expect(authorNames(toBookFormValues(makeBook({ authors: [] })))).toEqual([""]);
  });

  it("著者の行は、それぞれ別の key を持つ", () => {
    const { authors } = toBookFormValues(makeBook({ authors: makeAuthors("著者A", "著者B") }));

    expect(new Set(authors.map((row) => row.key)).size).toBe(2);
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
    const values = { ...emptyBookFormValues(), isbn: "4-480-68321-6" };

    const result = applyIsbnLookupResult(values, RESULT);

    const { authors, ...rest } = result;
    expect(rest).toEqual({
      title: "９９％の人が速くなる走り方",
      isbn: "9784480683212",
      publisher: "筑摩書房",
      published_date: "2018-05-08",
      list_price: "924",
      cover_image_url: "https://cover.openbd.jp/9784480683212.jpg",
    });
    expect(authors.map((row) => row.name)).toEqual(["平岩時雄"]);
  });

  it("著者を取得できたら、入力済みの行をすべて置き換える", () => {
    const values = withAuthors("入力した著者A", "入力した著者B");

    const result = applyIsbnLookupResult(values, { ...RESULT, authors: ["著者X", "著者Y"] });

    expect(authorNames(result)).toEqual(["著者X", "著者Y"]);
  });

  it("取得できた項目は、入力済みの値を上書きする", () => {
    const values = toBookFormValues(makeBook());

    expect(applyIsbnLookupResult(values, RESULT)).toMatchObject({
      title: "９９％の人が速くなる走り方",
      list_price: "924",
    });
  });

  it("取得できなかった（null や空の）項目は、入力済みの値を残す", () => {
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
