import { createContext, useContext } from "react";

/**
 * ログインの状態。
 * - checking：画面を開いた直後で、サーバーに確かめている
 * - disabled：ログイン機能が無効（手元の環境）。ログインなしで使える
 * - authenticated：ログインしている
 * - unauthenticated：ログインしていない、またはログインが切れた
 * - unknown：確かめられなかった（サーバーに接続できないなど）。画面はそのまま表示し、
 *   API が 401 を返したら unauthenticated にする
 */
export type AuthStatus =
  | { status: "checking" }
  | { status: "disabled" }
  | { status: "authenticated"; username: string }
  | { status: "unauthenticated" }
  | { status: "unknown" };

export type AuthContextValue = {
  auth: AuthStatus;
  /** ログインする。失敗したら ApiError を投げる */
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

/** ログインの状態と操作。AuthProvider の中で使う */
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) {
    throw new Error("useAuth は AuthProvider の中で使ってください");
  }
  return value;
}
