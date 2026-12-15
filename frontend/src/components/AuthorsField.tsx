import { useEffect, useRef } from "react";
import { type AuthorRow, MAX_AUTHORS, newAuthorRow } from "./bookFormValues.ts";
import styles from "./AuthorsField.module.css";
import formStyles from "./form.module.css";

type Props = {
  rows: AuthorRow[];
  onChange: (rows: AuthorRow[]) => void;
  /** 著者のエラーのメッセージ。どの行のものかは分からないので、囲みの下にまとめて出す */
  errors?: string[];
};

/** 操作のあとにフォーカスを移す先。行は key で指す（並びが変わっても同じ行を指せる） */
type FocusTarget =
  { kind: "input"; key: number } | { kind: "up" | "down"; key: number } | { kind: "add" };

const HINT = "1人ずつ入力します。訳者なども入れられます。並び順のとおりに表示します";

/** 著者の入力欄。1人1行で、追加・削除・並べ替えができる */
function AuthorsField({ rows, onChange, errors = [] }: Props) {
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const upButtons = useRef(new Map<number, HTMLButtonElement>());
  const downButtons = useRef(new Map<number, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  // 行を足す・消す・動かしたあとにフォーカスを移す先。描画し直したあとで移す
  const pendingFocus = useRef<FocusTarget | null>(null);

  useEffect(() => {
    const focusTarget = pendingFocus.current;
    if (focusTarget === null) {
      return;
    }
    pendingFocus.current = null;
    let element: HTMLElement | null | undefined;
    if (focusTarget.kind === "add") {
      element = addButton.current;
    } else if (focusTarget.kind === "input") {
      element = inputs.current.get(focusTarget.key);
    } else {
      const buttons = focusTarget.kind === "up" ? upButtons : downButtons;
      const button = buttons.current.get(focusTarget.key);
      // 端まで動かしてボタンが押せなくなったら、その行の入力欄に移る
      element = button?.disabled ? inputs.current.get(focusTarget.key) : button;
    }
    element?.focus();
  });

  const hintId = "book-authors-hint";
  const errorId = "book-authors-error";
  const describedBy = [hintId, errors.length > 0 && errorId].filter(Boolean).join(" ");

  function handleNameChange(key: number, name: string) {
    onChange(rows.map((row) => (row.key === key ? { ...row, name } : row)));
  }

  function handleAdd() {
    const row = newAuthorRow();
    onChange([...rows, row]);
    pendingFocus.current = { kind: "input", key: row.key };
  }

  function handleRemove(index: number) {
    // 消した行の次の行、なければ前の行、1行もなくなれば「著者を追加」に移る
    const next = rows[index + 1] ?? rows[index - 1];
    onChange(rows.filter((_, i) => i !== index));
    pendingFocus.current = next === undefined ? { kind: "add" } : { kind: "input", key: next.key };
  }

  function handleMove(index: number, direction: "up" | "down") {
    const target = direction === "up" ? index - 1 : index + 1;
    const moved = [...rows];
    [moved[index], moved[target]] = [moved[target], moved[index]];
    onChange(moved);
    // 続けて同じ向きに動かせるよう、動かした行の同じボタンに移る
    pendingFocus.current = { kind: direction, key: rows[index].key };
  }

  return (
    <fieldset className={styles.fieldset} aria-describedby={describedBy}>
      <legend className={styles.legend}>著者</legend>
      {rows.length > 0 && (
        <ol className={styles.rows}>
          {rows.map((row, index) => {
            const number = index + 1;
            const inputId = `book-author-${row.key}`;
            return (
              <li key={row.key} className={styles.row}>
                <label htmlFor={inputId} className={styles.rowLabel}>
                  著者 {number}
                </label>
                <input
                  id={inputId}
                  name="authors"
                  ref={(element) => {
                    if (element === null) {
                      inputs.current.delete(row.key);
                    } else {
                      inputs.current.set(row.key, element);
                    }
                  }}
                  type="text"
                  value={row.name}
                  onChange={(event) => handleNameChange(row.key, event.target.value)}
                  aria-invalid={errors.length > 0}
                  aria-describedby={describedBy}
                  className={`${formStyles.input} ${styles.input}`}
                />
                <button
                  type="button"
                  ref={(element) => {
                    if (element === null) {
                      upButtons.current.delete(row.key);
                    } else {
                      upButtons.current.set(row.key, element);
                    }
                  }}
                  onClick={() => handleMove(index, "up")}
                  disabled={index === 0}
                  aria-label={`著者 ${number} を上へ`}
                  className={styles.rowButton}
                >
                  ↑
                </button>
                <button
                  type="button"
                  ref={(element) => {
                    if (element === null) {
                      downButtons.current.delete(row.key);
                    } else {
                      downButtons.current.set(row.key, element);
                    }
                  }}
                  onClick={() => handleMove(index, "down")}
                  disabled={index === rows.length - 1}
                  aria-label={`著者 ${number} を下へ`}
                  className={styles.rowButton}
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(index)}
                  aria-label={`著者 ${number} を削除`}
                  className={styles.rowButton}
                >
                  削除
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div>
        <button
          type="button"
          ref={addButton}
          onClick={handleAdd}
          disabled={rows.length >= MAX_AUTHORS}
          className={formStyles.secondary}
        >
          著者を追加
        </button>
      </div>
      <p id={hintId} className={formStyles.hint}>
        {HINT}
        {rows.length >= MAX_AUTHORS && `（${MAX_AUTHORS}人まで）`}
      </p>
      {errors.length > 0 && (
        <p id={errorId} className={formStyles.fieldError}>
          {errors.join(" ")}
        </p>
      )}
    </fieldset>
  );
}

export default AuthorsField;
