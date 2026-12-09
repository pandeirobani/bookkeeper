import { type FormEvent, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { toApiError } from "../api/client.ts";
import { useAuth } from "../auth/AuthContext.ts";
import { safeNextPath } from "../auth/nextPath.ts";
import ErrorMessage from "../components/ErrorMessage.tsx";
import FormField from "../components/FormField.tsx";
import formStyles from "../components/form.module.css";

/** ログインの画面（/login）。ログインしたら、?next= の画面（なければ本の一覧）に戻る */
function LoginPage() {
  const { auth, signIn } = useAuth();
  const [searchParams] = useSearchParams();
  const next = safeNextPath(searchParams.get("next"));

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  // ログインした、またはログインが要らない環境なら、戻る先に移る
  if (auth.status === "authenticated" || auth.status === "disabled") {
    return <Navigate to={next} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (username === "" || password === "") {
      setErrors(["ID とパスワードを入力してください"]);
      return;
    }
    setSubmitting(true);
    setErrors([]);
    try {
      // 成功すると auth が authenticated になり、上の Navigate で戻る先に移る
      await signIn(username, password);
    } catch (error) {
      setErrors(toApiError(error).details.map((detail) => detail.msg));
      setPassword("");
      setSubmitting(false);
    }
  }

  return (
    <>
      <h2>ログイン</h2>
      <form className={formStyles.form} onSubmit={handleSubmit} noValidate>
        <ErrorMessage messages={errors} />
        <FormField id="username" label="ID" required>
          {(controlProps) => (
            <input
              {...controlProps}
              type="text"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          )}
        </FormField>
        <FormField id="password" label="パスワード" required>
          {(controlProps) => (
            <input
              {...controlProps}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </FormField>
        <div className={formStyles.actions}>
          <button type="submit" className={formStyles.submit} disabled={submitting}>
            {submitting ? "ログイン中…" : "ログイン"}
          </button>
        </div>
      </form>
    </>
  );
}

export default LoginPage;
