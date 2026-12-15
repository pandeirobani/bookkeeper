import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import AuthorsField from "./AuthorsField.tsx";
import { type AuthorRow, MAX_AUTHORS, newAuthorRow } from "./bookFormValues.ts";

/** 行を自分の状態として持ち、AuthorsField に渡す（フォームの代わり） */
function Harness({ initialNames, errors }: { initialNames: string[]; errors?: string[] }) {
  const [rows, setRows] = useState<AuthorRow[]>(() =>
    initialNames.map((name) => newAuthorRow(name)),
  );
  return <AuthorsField rows={rows} onChange={setRows} errors={errors} />;
}

function renderField(initialNames: string[], errors?: string[]) {
  render(<Harness initialNames={initialNames} errors={errors} />);
  return userEvent.setup();
}

/** 入力欄の値を、上から順に返す */
function names(): string[] {
  return screen
    .queryAllByRole("textbox")
    .map((input) => (input instanceof HTMLInputElement ? input.value : ""));
}

function button(name: string) {
  return screen.getByRole("button", { name });
}

describe("AuthorsField の表示", () => {
  it("「著者」の囲みの中に、1人1行で番号付きの入力欄を並べる", () => {
    renderField(["著者A", "著者B"]);

    const group = screen.getByRole("group", { name: "著者" });
    expect(group).toContainElement(screen.getByLabelText("著者 1"));
    expect(screen.getByLabelText("著者 1")).toHaveValue("著者A");
    expect(screen.getByLabelText("著者 2")).toHaveValue("著者B");
  });

  it("入力した名前が行の値になる", async () => {
    const user = renderField([""]);

    await user.type(screen.getByLabelText("著者 1"), "Martin Luther King, Jr.");

    expect(names()).toEqual(["Martin Luther King, Jr."]);
  });

  it("入力の仕方を、囲みと入力欄のヒントで伝える", () => {
    renderField(["著者A"]);

    expect(screen.getByLabelText("著者 1")).toHaveAccessibleDescription(
      "1人ずつ入力します。訳者なども入れられます。並び順のとおりに表示します",
    );
  });

  it("エラーがあれば囲みの下に出し、入力欄をエラーの状態にする", () => {
    renderField(["著者A", "著者A"], ["同じ著者が2回入っています"]);

    expect(screen.getByText("同じ著者が2回入っています")).toBeInTheDocument();
    expect(screen.getByLabelText("著者 1")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("著者 2")).toHaveAccessibleDescription(
      /同じ著者が2回入っています/,
    );
  });
});

describe("AuthorsField の追加", () => {
  it("行を足し、足した行の入力欄に移る", async () => {
    const user = renderField(["著者A"]);

    await user.click(button("著者を追加"));

    expect(names()).toEqual(["著者A", ""]);
    expect(screen.getByLabelText("著者 2")).toHaveFocus();
  });

  it(`${MAX_AUTHORS}人になったら、それ以上は足せない`, async () => {
    const user = renderField(Array.from({ length: MAX_AUTHORS - 1 }, (_, i) => `著者${i}`));

    await user.click(button("著者を追加"));

    expect(names()).toHaveLength(MAX_AUTHORS);
    expect(button("著者を追加")).toBeDisabled();
    expect(screen.getByText(/20人まで/)).toBeInTheDocument();
  });
});

describe("AuthorsField の削除", () => {
  it("行を消し、次の行の入力欄に移る", async () => {
    const user = renderField(["著者A", "著者B", "著者C"]);

    await user.click(button("著者 2 を削除"));

    expect(names()).toEqual(["著者A", "著者C"]);
    expect(screen.getByLabelText("著者 2")).toHaveValue("著者C");
    expect(screen.getByLabelText("著者 2")).toHaveFocus();
  });

  it("最後の行を消したら、前の行の入力欄に移る", async () => {
    const user = renderField(["著者A", "著者B"]);

    await user.click(button("著者 2 を削除"));

    expect(names()).toEqual(["著者A"]);
    expect(screen.getByLabelText("著者 1")).toHaveFocus();
  });

  it("1行もなくなったら、「著者を追加」に移る", async () => {
    const user = renderField(["著者A"]);

    await user.click(button("著者 1 を削除"));

    expect(names()).toEqual([]);
    expect(button("著者を追加")).toHaveFocus();
  });
});

describe("AuthorsField の並べ替え", () => {
  it("上へ動かし、動かした行の「上へ」に移る", async () => {
    const user = renderField(["著者A", "著者B", "著者C"]);

    await user.click(button("著者 3 を上へ"));

    expect(names()).toEqual(["著者A", "著者C", "著者B"]);
    // 動かした行は 2 番目になる
    expect(button("著者 2 を上へ")).toHaveFocus();
  });

  it("下へ動かし、動かした行の「下へ」に移る", async () => {
    const user = renderField(["著者A", "著者B", "著者C"]);

    await user.click(button("著者 1 を下へ"));

    expect(names()).toEqual(["著者B", "著者A", "著者C"]);
    expect(button("著者 2 を下へ")).toHaveFocus();
  });

  it("端まで動かしてボタンが押せなくなったら、その行の入力欄に移る", async () => {
    const user = renderField(["著者A", "著者B"]);

    await user.click(button("著者 2 を上へ"));

    expect(names()).toEqual(["著者B", "著者A"]);
    expect(screen.getByLabelText("著者 1")).toHaveFocus();
  });

  it("先頭の行は上へ、最後の行は下へ動かせない", () => {
    renderField(["著者A", "著者B"]);

    expect(button("著者 1 を上へ")).toBeDisabled();
    expect(button("著者 1 を下へ")).toBeEnabled();
    expect(button("著者 2 を上へ")).toBeEnabled();
    expect(button("著者 2 を下へ")).toBeDisabled();
  });
});
